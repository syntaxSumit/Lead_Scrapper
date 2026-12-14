const pLimit = require('p-limit');
const Lead = require('../models/Lead');
const SeenPlace = require('../models/SeenPlace');
const {
  fetchGooglePlacesCandidates,
  buildFullLocation,
  tryAcquireSearchLock,
  releaseSearchLock,
} = require('./places.service');
const { detectWebsiteInfo } = require('./websiteDetect.service');
const { computeLeadScore } = require('./scoring.service');
const { sanitizeHttpUrl } = require('../utils/safeHttp');

const MAX_NICHES = 10;
const WORKER_CONCURRENCY = 3;

// Per-user swarm state keyed by String(userId)
const swarmStates = new Map();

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

function hasWebsiteUrl(url) {
  return Boolean(url && String(url).trim());
}

/**
 * Filter candidates to businesses lacking a real website and rank them
 * by highest Google reviewCount (with rating as tie-breaker).
 */
function rankNoWebsiteByReviews(
  candidates,
  { minReviews = 0, perNicheLimit = 10, strictNoWebsite = true } = {}
) {
  if (!Array.isArray(candidates) || candidates.length === 0) return [];

  const minRev = Math.max(0, Number(minReviews) || 0);
  const limit = Math.max(1, Number(perNicheLimit) || 10);

  const filtered = candidates.filter(item => {
    if (!item) return false;

    const hasUrl = hasWebsiteUrl(item.websiteUrl);
    const status = item.websiteStatus;

    if (strictNoWebsite) {
      const isNoWebsite =
        status === 'NO_WEBSITE' ||
        ((!status || status === 'UNCHECKED') && !hasUrl);
      if (!isNoWebsite) return false;
    } else {
      const allowedStatuses = ['NO_WEBSITE', 'SOCIAL_ONLY', 'BROKEN'];
      const matchesNonStrict =
        status && status !== 'UNCHECKED'
          ? allowedStatuses.includes(status)
          : !hasUrl;
      if (!matchesNonStrict) return false;
    }

    return (Number(item.reviewCount) || 0) >= minRev;
  });

  filtered.sort(
    (a, b) =>
      (Number(b.reviewCount) || 0) - (Number(a.reviewCount) || 0) ||
      (Number(b.rating) || 0) - (Number(a.rating) || 0)
  );

  return filtered.slice(0, limit);
}

function mergeHigherReviewedCandidate(existing, incoming) {
  const incomingReviews = Number(incoming.reviewCount) || 0;
  const existingReviews = Number(existing.reviewCount) || 0;
  const incomingRating = Number(incoming.rating) || 0;
  const existingRating = Number(existing.rating) || 0;

  const preferIncoming =
    incomingReviews > existingReviews ||
    (incomingReviews === existingReviews && incomingRating > existingRating);

  const primary = preferIncoming ? incoming : existing;
  const secondary = preferIncoming ? existing : incoming;

  return {
    ...primary,
    phone: primary.phone || secondary.phone,
    email: primary.email || secondary.email,
    address: primary.address || secondary.address,
    lat: primary.lat ?? secondary.lat,
    lng: primary.lng ?? secondary.lng,
    rating: primary.rating ?? secondary.rating,
    reviewCount: primary.reviewCount ?? secondary.reviewCount,
  };
}

/**
 * Deduplicate leads across niches by place_id, normalized phone, or normalized name,
 * keeping the candidate with the highest reviewCount.
 */
function deduplicateCrossNiche(candidates, seenIds = new Set()) {
  const sorted = [...candidates].sort(
    (a, b) =>
      (Number(b.reviewCount) || 0) - (Number(a.reviewCount) || 0) ||
      (Number(b.rating) || 0) - (Number(a.rating) || 0)
  );

  const byId = new Map();
  const phoneToId = new Map();
  const nameToId = new Map();

  for (const item of sorted) {
    if (!item?.place_id || !item?.name) continue;
    if (seenIds.has(item.place_id)) continue;

    const phoneKey = normalizePhoneDigits(item.phone);
    const nameKey = normalizeNameKey(item.name);

    const dupId =
      (byId.has(item.place_id) && item.place_id) ||
      (phoneKey && phoneToId.get(phoneKey)) ||
      (nameKey.length >= 5 && nameToId.get(nameKey)) ||
      null;

    if (dupId && byId.has(dupId)) {
      byId.set(dupId, mergeHigherReviewedCandidate(byId.get(dupId), item));
      continue;
    }

    byId.set(item.place_id, item);
    if (phoneKey) phoneToId.set(phoneKey, item.place_id);
    if (nameKey.length >= 5) nameToId.set(nameKey, item.place_id);
  }

  return Array.from(byId.values()).sort(
    (a, b) =>
      (Number(b.reviewCount) || 0) - (Number(a.reviewCount) || 0) ||
      (Number(b.rating) || 0) - (Number(a.rating) || 0)
  );
}

function snapshotState(state) {
  if (!state) {
    return {
      running: false,
      startedAt: null,
      finishedAt: null,
      totalNiches: 0,
      completedNiches: 0,
      totalLeadsSaved: 0,
      workers: [],
      error: null,
    };
  }
  return {
    ...state,
    workers: state.workers.map(w => ({ ...w })),
  };
}

function sanitizeNiches(niches) {
  if (!Array.isArray(niches)) return [];
  const seen = new Set();
  const clean = [];
  for (const raw of niches) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push(trimmed);
  }
  return clean;
}

function createValidationError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

async function runWorkerForNiche({
  worker,
  fullLocation,
  effectiveCountry,
  lat,
  lng,
  radius,
  perNicheLimit,
  minReviews,
  strictNoWebsite,
  baseSeenSet,
  state,
}) {
  worker.status = 'scanning';
  worker.message = 'Searching Google Places...';

  try {
    const workerSeenSet = new Set(baseSeenSet);
    const fetchLimit = Math.min(Math.max(perNicheLimit * 4, 40), 60);

    const candidates = await fetchGooglePlacesCandidates({
      query: worker.niche,
      category: worker.niche,
      fullLocation,
      country: effectiveCountry,
      lat,
      lng,
      radius: radius || 50000,
      limit: fetchLimit,
      seenSet: workerSeenSet,
    });

    worker.scanned = candidates.length;

    let classified;
    if (strictNoWebsite) {
      // Fast path: skip HTTP probing completely when strictly requiring no website
      classified = candidates
        .filter(item => !hasWebsiteUrl(item.websiteUrl))
        .map(item => ({
          ...item,
          websiteUrl: null,
          websiteStatus: 'NO_WEBSITE',
          niche: worker.niche,
        }));
    } else {
      const minRev = Math.max(0, Number(minReviews) || 0);
      const reviewEligible = candidates.filter(
        item => (Number(item.reviewCount) || 0) >= minRev
      );
      if (reviewEligible.some(item => hasWebsiteUrl(item.websiteUrl))) {
        worker.message = 'Checking business websites...';
      }
      const probeLimit = pLimit(10);
      classified = await Promise.all(
        reviewEligible.map(item =>
          probeLimit(async () => {
            if (!hasWebsiteUrl(item.websiteUrl)) {
              return {
                ...item,
                websiteUrl: null,
                websiteStatus: 'NO_WEBSITE',
                niche: worker.niche,
              };
            }
            const { status, email } = await detectWebsiteInfo(item.websiteUrl);
            return {
              ...item,
              websiteStatus: status,
              email: item.email || email || undefined,
              niche: worker.niche,
            };
          })
        )
      );
    }

    const ranked = rankNoWebsiteByReviews(classified, {
      minReviews,
      perNicheLimit,
      strictNoWebsite,
    });

    worker.status = 'done';
    worker.matched = ranked.length;
    worker.topReviewCount = ranked[0]?.reviewCount ?? 0;
    worker.message =
      ranked.length > 0
        ? `Found ${ranked.length} lead${ranked.length === 1 ? '' : 's'} (top: ${worker.topReviewCount} reviews)`
        : 'No matching leads found';

    return ranked;
  } catch (err) {
    worker.status = 'error';
    worker.error = err.message || 'Worker failed';
    worker.message = worker.error;
    throw err;
  } finally {
    state.completedNiches += 1;
  }
}

async function executeNicheSwarm({
  state,
  location,
  stateRegion,
  country,
  lat,
  lng,
  radius,
  perNicheLimit,
  minReviews,
  strictNoWebsite,
  userId,
}) {
  try {
    const [seenRecords, existingLeads] = await Promise.all([
      SeenPlace.find({ userId }).select('place_id').lean(),
      Lead.find({ userId }).select('place_id name').lean(),
    ]);

    const seenSet = new Set(seenRecords.map(s => s.place_id));
    for (const el of existingLeads) {
      if (el.place_id) seenSet.add(el.place_id);
    }

    const { effectiveCountry, fullLocation } = buildFullLocation(location, stateRegion, country);

    const limitConcurrency = pLimit(WORKER_CONCURRENCY);
    const settled = await Promise.allSettled(
      state.workers.map(worker =>
        limitConcurrency(() =>
          runWorkerForNiche({
            worker,
            fullLocation,
            effectiveCountry,
            lat,
            lng,
            radius,
            perNicheLimit,
            minReviews,
            strictNoWebsite,
            baseSeenSet: seenSet,
            state,
          })
        )
      )
    );

    const allRanked = [];
    const errors = [];
    for (const outcome of settled) {
      if (outcome.status === 'fulfilled') {
        allRanked.push(...outcome.value);
      } else {
        errors.push(outcome.reason?.message || 'Worker failed');
      }
    }

    if (errors.length === state.workers.length) {
      state.error = errors[0] || 'All niche workers failed';
      return;
    }

    const deduped = deduplicateCrossNiche(allRanked, seenSet);

    if (deduped.length > 0) {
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

      await SeenPlace.bulkWrite(
        deduped.map(p => ({
          updateOne: {
            filter: { userId, place_id: p.place_id },
            update: { $setOnInsert: { userId, place_id: p.place_id, name: p.name } },
            upsert: true,
          },
        })),
        { ordered: false }
      );

      const docs = deduped.map(item => {
        const nicheLabel = item.niche || item.category;
        const doc = {
          place_id: item.place_id,
          name: item.name,
          category: nicheLabel,
          address: item.address,
          country: item.country || effectiveCountry || undefined,
          phone: item.phone,
          email: item.email,
          rating: item.rating,
          reviewCount: item.reviewCount,
          mapsUrl: sanitizeHttpUrl(item.mapsUrl),
          websiteUrl: sanitizeHttpUrl(item.websiteUrl),
          websiteStatus: item.websiteStatus || 'NO_WEBSITE',
          lat: item.lat,
          lng: item.lng,
          openingHours: item.openingHours || [],
          searchQuery: fullLocation ? `${nicheLabel} in ${fullLocation}` : nicheLabel,
          source: item.source || 'google_maps',
          sourceUrl: sanitizeHttpUrl(item.sourceUrl),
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

      state.totalLeadsSaved = docs.length;
    }
  } catch (err) {
    state.error = err.message || 'Swarm execution failed';
  } finally {
    releaseSearchLock(userId, 'swarm');
    state.running = false;
    state.finishedAt = new Date();
  }
}

/**
 * Validate inputs and launch a background parallel niche-hunting swarm for a user.
 */
async function startNicheSwarm({
  niches,
  location,
  state: stateRegion,
  country,
  lat,
  lng,
  radius,
  perNicheLimit = 10,
  minReviews = 0,
  strictNoWebsite = true,
  userId,
}) {
  if (!userId) {
    throw createValidationError('userId is required', 400);
  }

  const cleanNiches = sanitizeNiches(niches);
  if (cleanNiches.length === 0 || cleanNiches.length > MAX_NICHES) {
    throw createValidationError(
      `Provide between 1 and ${MAX_NICHES} unique non-empty niches`,
      400
    );
  }

  const hasCoords = lat != null && lng != null;
  const hasLocationText = Boolean(
    String(location || '').trim() ||
    String(stateRegion || '').trim()
  );
  if (!hasLocationText && !hasCoords) {
    throw createValidationError(
      'City/area, state/region, or coordinates are required',
      400
    );
  }

  const userKey = String(userId);
  const existing = swarmStates.get(userKey);
  if (existing?.running) {
    throw createValidationError('A niche swarm is already running for this user', 409);
  }
  const lock = tryAcquireSearchLock(userKey, 'swarm');
  if (!lock.ok) {
    throw createValidationError(
      lock.activeType === 'discovery'
        ? 'A lead search is already in progress for this user'
        : 'A niche swarm is already running for this user',
      409
    );
  }

  const safePerNicheLimit = Math.max(1, Math.min(parseInt(perNicheLimit, 10) || 10, 50));
  const safeMinReviews = Math.max(0, parseInt(minReviews, 10) || 0);
  const safeStrict = strictNoWebsite !== false;

  const swarmState = {
    running: true,
    startedAt: new Date(),
    finishedAt: null,
    totalNiches: cleanNiches.length,
    completedNiches: 0,
    totalLeadsSaved: 0,
    workers: cleanNiches.map(niche => ({
      niche,
      status: 'queued',
      scanned: 0,
      matched: 0,
      topReviewCount: 0,
      message: 'Queued...',
      error: null,
    })),
    error: null,
  };

  swarmStates.set(userKey, swarmState);

  // Fire-and-forget background execution; status is polled via getNicheSwarmStatus
  void executeNicheSwarm({
    state: swarmState,
    location,
    stateRegion,
    country,
    lat,
    lng,
    radius,
    perNicheLimit: safePerNicheLimit,
    minReviews: safeMinReviews,
    strictNoWebsite: safeStrict,
    userId,
  });

  return { started: true, state: snapshotState(swarmState) };
}

function getNicheSwarmStatus(userId) {
  if (!userId) return snapshotState(null);
  return snapshotState(swarmStates.get(String(userId)));
}

module.exports = {
  startNicheSwarm,
  getNicheSwarmStatus,
  rankNoWebsiteByReviews,
  deduplicateCrossNiche,
};
