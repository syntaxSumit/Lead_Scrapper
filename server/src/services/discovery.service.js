const pLimit = require('p-limit');
const Lead = require('../models/Lead');
const { syncLeads } = require('./sampleBuildSync.service');
const SeenPlace = require('../models/SeenPlace');
const { fetchGooglePlacesCandidates, buildFullLocation } = require('./places.service');
const { fetchWebSocialCandidates } = require('./sources/webSocial.service');
const { fetchRedditCandidates } = require('./sources/reddit.service');
const { detectWebsiteInfo } = require('./websiteDetect.service');
const { computeLeadScore } = require('./scoring.service');
const { sanitizeHttpUrl } = require('../utils/safeHttp');

const VALID_SOURCES = ['google_maps', 'web_social', 'reddit'];
const activeDiscoveryUsers = new Set();

function normalizePhoneDigits(phone) {
  if (!phone) return '';
  const digits = String(phone).replace(/\D/g, '');
  return digits.length >= 8 ? digits.slice(-10) : '';
}

function normalizeNameKey(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

/**
 * Merge candidate fields if a duplicate is encountered across platforms
 * (keeps primary source, fills missing phone/email/website/coords).
 */
function mergeCandidate(existing, incoming) {
  return {
    ...existing,
    phone: existing.phone || incoming.phone,
    email: existing.email || incoming.email,
    address: existing.address || incoming.address,
    websiteUrl: existing.websiteUrl || incoming.websiteUrl,
    lat: existing.lat ?? incoming.lat,
    lng: existing.lng ?? incoming.lng,
    rating: existing.rating ?? incoming.rating,
    reviewCount: existing.reviewCount ?? incoming.reviewCount,
    intentSignal: existing.intentSignal || incoming.intentSignal,
  };
}

function deduplicateCandidates(rawList, seenIds) {
  const byId = new Map();
  const phoneToId = new Map();
  const nameToId = new Map();

  for (const item of rawList) {
    if (!item?.place_id || !item?.name) continue;
    if (seenIds.has(item.place_id)) continue;

    const phoneKey = normalizePhoneDigits(item.phone);
    const nameKey = normalizeNameKey(item.name);

    const dupId =
      (phoneKey && phoneToId.get(phoneKey)) ||
      (nameKey.length >= 5 && nameToId.get(nameKey)) ||
      null;

    if (dupId && byId.has(dupId)) {
      byId.set(dupId, mergeCandidate(byId.get(dupId), item));
      continue;
    }

    byId.set(item.place_id, item);
    if (phoneKey) phoneToId.set(phoneKey, item.place_id);
    if (nameKey.length >= 5) nameToId.set(nameKey, item.place_id);
  }

  return Array.from(byId.values());
}

/**
 * Interleave results round-robin across sources so one high-volume source
 * doesn't crowd out the rest before targetLimit is reached.
 */
function interleaveBySource(items) {
  const buckets = new Map();
  for (const item of items) {
    const src = item.source || 'google_maps';
    if (!buckets.has(src)) buckets.set(src, []);
    buckets.get(src).push(item);
  }
  const result = [];
  let added = true;
  while (added) {
    added = false;
    for (const arr of buckets.values()) {
      if (arr.length > 0) {
        result.push(arr.shift());
        added = true;
      }
    }
  }
  return result;
}

async function discoverLeads({
  query,
  location,
  state,
  country,
  lat,
  lng,
  radius = 15000,
  category,
  userId,
  limit = 20,
  onlyNeedWebsite = true,
  sources = ['google_maps'],
}) {
  const targetLimit = Math.max(1, Math.min(parseInt(limit, 10) || 20, 60));
  const activeSources = Array.isArray(sources) && sources.length > 0
    ? sources.filter(s => VALID_SOURCES.includes(s))
    : ['google_maps'];

  if (activeSources.length === 0) {
    const err = new Error('Select at least one valid discovery platform');
    err.statusCode = 400;
    throw err;
  }

  const userKey = String(userId);
  if (activeDiscoveryUsers.has(userKey)) {
    const err = new Error('A search is already in progress');
    err.statusCode = 409;
    throw err;
  }
  activeDiscoveryUsers.add(userKey);

  try {
  // Load previously seen IDs so user never gets repeats
  const [seenRecords, existingLeads] = await Promise.all([
    SeenPlace.find({ userId }).select('place_id').lean(),
    Lead.find({ userId }).select('place_id name').lean(),
  ]);
  const seenIds = new Set(seenRecords.map(s => s.place_id));
  for (const el of existingLeads) seenIds.add(el.place_id);

  const { fullLocation } = buildFullLocation(location, state);
  const perSourceLimit = Math.max(10, Math.ceil(targetLimit / activeSources.length) + 5);

  const sourceFetchers = {
    google_maps: () =>
      fetchGooglePlacesCandidates({
        query,
        fullLocation,
        lat,
        lng,
        radius: radius || 50000,
        category,
        limit: perSourceLimit,
        seenSet: new Set(seenIds),
      }),
    web_social: () =>
      fetchWebSocialCandidates({
        query,
        category,
        fullLocation,
        limit: perSourceLimit,
      }),
    reddit: () =>
      fetchRedditCandidates({
        query,
        category,
        fullLocation,
        limit: perSourceLimit,
      }),
  };

  // Run all chosen platforms concurrently; one failing source won't block others
  const settled = await Promise.allSettled(
    activeSources.map(src => sourceFetchers[src]().then(list => ({ src, list })))
  );

  const allRaw = [];
  const warnings = [];

  for (let i = 0; i < settled.length; i++) {
    const src = activeSources[i];
    const outcome = settled[i];
    if (outcome.status === 'fulfilled') {
      allRaw.push(...outcome.value.list);
    } else {
      const msg = outcome.reason?.message || 'Failed';
      console.warn(`[discovery:${src}]`, msg);
      warnings.push(`${src}: ${msg}`);
    }
  }

  // If EVERY chosen source errored out, throw the first error so the user gets clear feedback
  if (allRaw.length === 0 && warnings.length === activeSources.length) {
    throw new Error(warnings[0]);
  }

  const deduped = interleaveBySource(deduplicateCandidates(allRaw, seenIds));

  // Probe websites concurrently (bounded to 10 sockets) for candidates that weren't pre-classified
  const probeLimit = pLimit(10);
  const probed = await Promise.all(
    deduped.slice(0, targetLimit * 2).map(item =>
      probeLimit(async () => {
        if (item.websiteStatus) {
          return item;
        }
        const { status, email } = await detectWebsiteInfo(item.websiteUrl);
        return {
          ...item,
          websiteStatus: status,
          email: item.email || email || undefined,
        };
      })
    )
  );

  // Segregate leads needing websites vs fallback
  const selected = [];
  const fallback = [];

  for (const item of probed) {
    const needsWebsite = ['NO_WEBSITE', 'BROKEN', 'SOCIAL_ONLY'].includes(item.websiteStatus);
    if (onlyNeedWebsite) {
      if (needsWebsite && selected.length < targetLimit) selected.push(item);
      else if (!needsWebsite) fallback.push(item);
    } else if (selected.length < targetLimit) {
      selected.push(item);
    }
  }

  if (selected.length < targetLimit && fallback.length > 0) {
    selected.push(...fallback.slice(0, targetLimit - selected.length));
  }

  // Archive current active leads into SeenPlace
  if (existingLeads.length > 0) {
    await SeenPlace.bulkWrite(
      existingLeads.map(l => ({
        updateOne: {
          filter: { userId, place_id: l.place_id },
          update: { $setOnInsert: { userId, place_id: l.place_id, name: l.name } },
          upsert: true,
        },
      })),
      { ordered: false }
    );
  }

  await Lead.deleteMany({ userId });

  const sourceStats = {};
  if (selected.length > 0) {
    await SeenPlace.bulkWrite(
      selected.map(p => ({
        updateOne: {
          filter: { userId, place_id: p.place_id },
          update: { $setOnInsert: { userId, place_id: p.place_id, name: p.name } },
          upsert: true,
        },
      })),
      { ordered: false }
    );

    const docs = selected.map(p => {
      const src = p.source || 'google_maps';
      sourceStats[src] = (sourceStats[src] || 0) + 1;

      const doc = {
        place_id: p.place_id,
        name: p.name,
        category: p.category || category || query,
        address: p.address,
        country: p.country || undefined,
        phone: p.phone,
        email: p.email,
        rating: p.rating,
        reviewCount: p.reviewCount,
        mapsUrl: sanitizeHttpUrl(p.mapsUrl),
        websiteUrl: sanitizeHttpUrl(p.websiteUrl),
        websiteStatus: p.websiteStatus || 'UNCHECKED',
        lat: p.lat,
        lng: p.lng,
        openingHours: p.openingHours || [],
        searchQuery: fullLocation ? `${category || query} in ${fullLocation}` : (category || query),
        source: src,
        sourceUrl: sanitizeHttpUrl(p.sourceUrl),
        intentSignal: p.intentSignal,
        userId,
      };
      const scores = computeLeadScore(doc);
      doc.leadScore = scores.leadScore;
      doc.scoreLabel = scores.scoreLabel;
      return doc;
    });

    await Lead.bulkWrite(
      docs.map(doc => ({
        updateOne: {
          filter: { place_id: doc.place_id, userId },
          update: { $set: doc },
          upsert: true,
        },
      })),
      { ordered: false }
    );
    syncLeads(docs);
  }

  const leads = await Lead.find({ userId })
    .sort({ leadScore: -1, reviewCount: -1, rating: -1 })
    .lean();

  return { leads, sourceStats, warnings };
  } finally {
    activeDiscoveryUsers.delete(userKey);
  }
}

module.exports = {
  discoverLeads,
  VALID_SOURCES,
  deduplicateCandidates,
  interleaveBySource,
};
