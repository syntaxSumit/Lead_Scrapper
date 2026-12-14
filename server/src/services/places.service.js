const axios = require('axios');
const crypto = require('crypto');
const Lead = require('../models/Lead');
const SeenPlace = require('../models/SeenPlace');
const { detectWebsiteInfo } = require('./websiteDetect.service');
const { computeLeadScore } = require('./scoring.service');
const { externalApiQueue } = require('../middleware/rateLimit');
const { sanitizeHttpUrl } = require('../utils/safeHttp');

const PLACES_BASE = 'https://places.googleapis.com/v1';

// Shared per-user lock so discovery search and niche swarm cannot race on Lead collection
const activeUserSearchLocks = new Map();

function tryAcquireSearchLock(userId, jobType) {
  const key = String(userId);
  const existing = activeUserSearchLocks.get(key);
  if (existing) {
    return { ok: false, activeType: existing };
  }
  activeUserSearchLocks.set(key, jobType);
  return { ok: true };
}

function releaseSearchLock(userId, jobType) {
  const key = String(userId);
  if (activeUserSearchLocks.get(key) === jobType) {
    activeUserSearchLocks.delete(key);
  }
}

// Map friendly category names → Google Places types
const CATEGORY_TYPE_MAP = {
  salon:        'hair_salon',
  'hair salon': 'hair_salon',
  clinic:       'doctor',
  hospital:     'hospital',
  restaurant:   'restaurant',
  gym:          'gym',
  hotel:        'hotel',
  school:       'school',
  college:      'university',
  dentist:      'dentist',
  dental:       'dentist',
  pharmacy:     'pharmacy',
  bakery:       'bakery',
  cafe:         'cafe',
  bar:          'bar',
  spa:          'spa',
  lawyer:       'lawyer',
  bank:         'bank',
  supermarket:  'supermarket',
};

function toGoogleType(category) {
  if (!category) return 'establishment';
  const key = category.toLowerCase().trim();
  return CATEGORY_TYPE_MAP[key] || 'establishment';
}

function extractCountryFromAddress(address) {
  if (!address || typeof address !== 'string') return undefined;
  const parts = address.split(',').map(s => s.trim()).filter(Boolean);
  if (parts.length < 2) return undefined;
  const last = parts[parts.length - 1];
  // Ignore pure postal codes or street tokens
  if (!last || /^\d[\d\s-]*$/.test(last)) return undefined;
  return last;
}

function buildFullLocation(location, state, country) {
  const locParts = [];
  if (location && String(location).trim()) locParts.push(String(location).trim());
  if (state && String(state).trim()) {
    const cleanState = String(state).trim();
    if (!location || !String(location).toLowerCase().includes(cleanState.toLowerCase())) {
      locParts.push(cleanState);
    }
  }
  const effectiveCountry = country && String(country).trim() ? String(country).trim() : undefined;
  if (effectiveCountry) {
    const joinedSoFar = locParts.join(', ').toLowerCase();
    if (!joinedSoFar.includes(effectiveCountry.toLowerCase())) {
      locParts.push(effectiveCountry);
    }
  }
  return { effectiveCountry, fullLocation: locParts.join(', ') };
}

async function fetchGooglePlacesCandidates({
  query,
  fullLocation,
  country,
  lat,
  lng,
  radius = 50000,
  category,
  limit = 20,
  seenSet = new Set(),
}) {
  if (!process.env.GOOGLE_PLACES_API_KEY) {
    throw new Error('GOOGLE_PLACES_API_KEY is not configured');
  }

  const targetLimit = Math.max(1, Math.min(parseInt(limit, 10) || 20, 60));
  const headers = {
    'X-Goog-Api-Key': process.env.GOOGLE_PLACES_API_KEY,
    'Content-Type': 'application/json',
  };

  const BASE_FIELDS = [
    'places.id',
    'places.displayName',
    'places.formattedAddress',
    'places.internationalPhoneNumber',
    'places.nationalPhoneNumber',
    'places.rating',
    'places.userRatingCount',
    'places.websiteUri',
    'places.location',
    'places.googleMapsUri',
    'places.types',
    'places.regularOpeningHours',
  ];

  const isNearby = Number.isFinite(lat) && Number.isFinite(lng);
  const clampedRadius = Math.min(Math.max(1, parseFloat(radius) || 50000), 50000);
  const cleanFullLoc = fullLocation && String(fullLocation).trim() ? String(fullLocation).trim() : '';
  const cleanCountry = country && String(country).trim() ? String(country).trim() : '';
  const queryLocation = cleanCountry && (!cleanFullLoc || !cleanFullLoc.toLowerCase().includes(cleanCountry.toLowerCase()))
    ? (cleanFullLoc ? `${cleanFullLoc}, ${cleanCountry}` : cleanCountry)
    : cleanFullLoc;
  const searchSubject = category || query;
  const textQuery = queryLocation ? `${searchSubject} in ${queryLocation}` : searchSubject;
  const candidates = [];
  let pageToken = null;
  let iteration = 0;
  const maxIterations = 5;

  do {
    iteration++;
    const googleType = toGoogleType(category);
    const useNearby = isNearby && !query && targetLimit <= 20 && googleType && googleType !== 'establishment' && iteration === 1;

    const endpoint = useNearby
      ? `${PLACES_BASE}/places:searchNearby`
      : `${PLACES_BASE}/places:searchText`;

    const body = useNearby
      ? {
          locationRestriction: {
            circle: { center: { latitude: lat, longitude: lng }, radius: clampedRadius },
          },
          includedTypes: [googleType],
          maxResultCount: 20,
        }
      : isNearby
      ? {
          textQuery,
          locationBias: {
            circle: { center: { latitude: lat, longitude: lng }, radius: clampedRadius },
          },
          maxResultCount: 20,
          ...(pageToken ? { pageToken } : {}),
        }
      : {
          textQuery,
          maxResultCount: 20,
          ...(pageToken ? { pageToken } : {}),
        };

    const fieldMask = useNearby
      ? BASE_FIELDS.join(',')
      : [...BASE_FIELDS, 'nextPageToken'].join(',');

    let res;
    try {
      res = await externalApiQueue(() =>
        axios.post(endpoint, body, {
          headers: { ...headers, 'X-Goog-FieldMask': fieldMask },
          timeout: 15000,
        })
      );
    } catch (apiErr) {
      const details = apiErr.response?.data?.error?.details;
      const detailMsg = details?.[0]?.fieldViolations?.[0]?.description || apiErr.response?.data?.error?.message || apiErr.message;
      console.error('[places API error]:', detailMsg);
      throw new Error(`Google Places search failed: ${detailMsg}`);
    }

    const data = res.data;
    const rawPlaces = data.places || [];

    for (const p of rawPlaces) {
      if (seenSet.has(p.id)) continue;
      seenSet.add(p.id);
      candidates.push({
        place_id: p.id,
        name: p.displayName?.text || 'Unknown',
        category: category || query,
        address: p.formattedAddress,
        country: cleanCountry || extractCountryFromAddress(p.formattedAddress) || undefined,
        phone: p.internationalPhoneNumber || p.nationalPhoneNumber,
        rating: p.rating,
        reviewCount: p.userRatingCount,
        mapsUrl: sanitizeHttpUrl(p.googleMapsUri),
        websiteUrl: sanitizeHttpUrl(p.websiteUri),
        lat: p.location?.latitude,
        lng: p.location?.longitude,
        openingHours: p.regularOpeningHours?.weekdayDescriptions || [],
        source: 'google_maps',
        sourceUrl: sanitizeHttpUrl(p.googleMapsUri),
      });
    }

    pageToken = data.nextPageToken || null;
    if (candidates.length >= targetLimit * 2) break;
    if (pageToken) await new Promise(r => setTimeout(r, 1500));
  } while (pageToken && iteration < maxIterations);

  return candidates;
}

async function searchPlaces({
  query,
  location,
  state,
  country,
  lat,
  lng,
  radius = 50000,
  category,
  userId,
  limit = 20,
  onlyNeedWebsite = true,
}) {
  const targetLimit = Math.max(1, Math.min(parseInt(limit, 10) || 20, 60));

  // 1. Fetch all place_ids this user has EVER seen (to ensure zero duplicate businesses)
  const seenRecords = await SeenPlace.find({ userId }).select('place_id').lean();
  const seenSet = new Set(seenRecords.map(s => s.place_id));

  // Also include currently existing leads in memory
  const existingLeads = await Lead.find({ userId }).select('place_id name').lean();
  for (const el of existingLeads) {
    seenSet.add(el.place_id);
  }

  const headers = {
    'X-Goog-Api-Key': process.env.GOOGLE_PLACES_API_KEY,
    'Content-Type': 'application/json',
  };

  const BASE_FIELDS = [
    'places.id',
    'places.displayName',
    'places.formattedAddress',
    'places.internationalPhoneNumber',
    'places.nationalPhoneNumber',
    'places.rating',
    'places.userRatingCount',
    'places.websiteUri',
    'places.location',
    'places.googleMapsUri',
    'places.types',
    'places.regularOpeningHours',
  ];

  // Build geographic location string (City, State/Region, Country)
  const effectiveCountry = country || (state ? 'India' : '');
  const locParts = [];
  if (location) locParts.push(location.trim());
  if (state && (!location || !location.toLowerCase().includes(state.toLowerCase()))) {
    locParts.push(state.trim());
  }
  if (effectiveCountry) {
    const joinedSoFar = locParts.join(', ').toLowerCase();
    if (!joinedSoFar.includes(effectiveCountry.toLowerCase())) {
      locParts.push(effectiveCountry.trim());
    }
  }
  const fullLocation = locParts.join(', ');

  const isNearby = lat != null && lng != null;
  const places = [];
  const fallbackCandidates = [];
  let pageToken = null;
  let iteration = 0;
  const maxIterations = 5;

  do {
    iteration++;
    const googleType = toGoogleType(category);
    const useNearby = isNearby && targetLimit <= 20 && googleType && googleType !== 'establishment' && iteration === 1;

    const endpoint = useNearby
      ? `${PLACES_BASE}/places:searchNearby`
      : `${PLACES_BASE}/places:searchText`;

    const body = useNearby
      ? {
          locationRestriction: {
            circle: { center: { latitude: lat, longitude: lng }, radius: parseFloat(radius || 50000) },
          },
          includedTypes: [googleType],
          maxResultCount: 20,
        }
      : isNearby
      ? {
          textQuery: fullLocation ? `${category || query} in ${fullLocation}` : (category || query),
          locationBias: {
            circle: { center: { latitude: lat, longitude: lng }, radius: parseFloat(radius || 50000) },
          },
          maxResultCount: 20,
          ...(pageToken ? { pageToken } : {}),
        }
      : {
          textQuery: fullLocation ? `${category || query} in ${fullLocation}` : (category || query),
          maxResultCount: 20,
          ...(pageToken ? { pageToken } : {}),
        };

    const fieldMask = useNearby
      ? BASE_FIELDS.join(',')
      : [...BASE_FIELDS, 'nextPageToken'].join(',');

    let res;
    try {
      res = await externalApiQueue(() =>
        axios.post(endpoint, body, {
          headers: { ...headers, 'X-Goog-FieldMask': fieldMask },
          timeout: 15000,
        })
      );
    } catch (apiErr) {
      const details = apiErr.response?.data?.error?.details;
      const detailMsg = details?.[0]?.fieldViolations?.[0]?.description || apiErr.response?.data?.error?.message || apiErr.message;
      console.error('[places API error]:', detailMsg);
      throw new Error(`Google Places search failed: ${detailMsg}`);
    }

    const data = res.data;
    const rawPlaces = data.places || [];

    // Filter out ANY business that this user has already seen before
    const freshBatch = rawPlaces.filter(p => !seenSet.has(p.id));

    // Mark as seen immediately so pagination never duplicates
    for (const p of freshBatch) {
      seenSet.add(p.id);
    }

    // Probe website status & extract public contact email concurrently (3s fast probe)
    const probedBatch = await Promise.all(
      freshBatch.map(async p => {
        const websiteUrl = p.websiteUri || null;
        const { status: websiteStatus, email } = await detectWebsiteInfo(websiteUrl);
        return { ...p, websiteStatus, email, probedWebsiteUrl: websiteUrl };
      })
    );

    // Segregate candidates: businesses that NEED a website vs already have one
    for (const item of probedBatch) {
      const needsWebsite = ['NO_WEBSITE', 'BROKEN', 'SOCIAL_ONLY'].includes(item.websiteStatus);

      if (onlyNeedWebsite) {
        if (needsWebsite && places.length < targetLimit) {
          places.push(item);
        } else if (!needsWebsite) {
          fallbackCandidates.push(item);
        }
      } else {
        if (places.length < targetLimit) {
          places.push(item);
        }
      }
    }

    pageToken = data.nextPageToken || null;

    if (places.length >= targetLimit) {
      break;
    }

    if (pageToken && places.length < targetLimit) {
      await new Promise(r => setTimeout(r, 1500));
    }
  } while (pageToken && places.length < targetLimit && iteration < maxIterations);

  // If strict filtering was requested but not enough leads without sites were found,
  // top-up with fallback candidates sorted by quality so user never gets an empty screen
  if (places.length < targetLimit && fallbackCandidates.length > 0) {
    const needed = targetLimit - places.length;
    places.push(...fallbackCandidates.slice(0, needed));
  }

  // 2. Archive and replace existing leads only when new places were discovered
  if (places.length > 0) {
    if (existingLeads.length > 0) {
      const archiveOps = existingLeads.map(l => ({
        updateOne: {
          filter: { userId, place_id: l.place_id },
          update: { $setOnInsert: { userId, place_id: l.place_id, name: l.name } },
          upsert: true,
        },
      }));
      await SeenPlace.bulkWrite(archiveOps);
    }

    await Lead.deleteMany({ userId });

    // Record new places in SeenPlace
    const newSeenOps = places.map(p => ({
      updateOne: {
        filter: { userId, place_id: p.id },
        update: { $setOnInsert: { userId, place_id: p.id, name: p.displayName?.text } },
        upsert: true,
      },
    }));
    await SeenPlace.bulkWrite(newSeenOps);

    // Process all discovered places (scoring & metadata)
    const placeDocs = places.map(p => {
      const placeId = p.id;
      const websiteUrl = p.probedWebsiteUrl ?? (p.websiteUri || null);
      const websiteStatus = p.websiteStatus;

      const doc = {
        place_id:    placeId,
        name:        p.displayName?.text || 'Unknown',
        category:    category || query,
        address:     p.formattedAddress,
        country:     effectiveCountry || undefined,
        phone:       p.internationalPhoneNumber || p.nationalPhoneNumber,
        email:       p.email || undefined,
        rating:      p.rating,
        reviewCount: p.userRatingCount,
        mapsUrl:     p.googleMapsUri,
        websiteUrl,
        websiteStatus,
        lat:         p.location?.latitude,
        lng:         p.location?.longitude,
        openingHours: p.regularOpeningHours?.weekdayDescriptions || [],
        searchQuery: fullLocation ? `${category || query} in ${fullLocation}` : (category || query),
        userId,
      };

      const scores = computeLeadScore(doc);
      doc.leadScore  = scores.leadScore;
      doc.scoreLabel = scores.scoreLabel;
      return doc;
    });

    // Bulk insert new leads
    const bulkOps = placeDocs.map(doc => ({
      updateOne: {
        filter: { place_id: doc.place_id, userId },
        update: { $set: doc },
        upsert: true,
      },
    }));
    await Lead.bulkWrite(bulkOps);
  }

  // Return leads with the HOTTEST leads first (highest leadScore, reviewCount, and rating)
  return Lead.find({ userId })
    .sort({ leadScore: -1, reviewCount: -1, rating: -1 })
    .lean();
}

module.exports = {
  searchPlaces,
  fetchGooglePlacesCandidates,
  buildFullLocation,
  tryAcquireSearchLock,
  releaseSearchLock,
};
