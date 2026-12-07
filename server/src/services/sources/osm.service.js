const https = require('https');
const axios = require('axios');
const { externalApiQueue } = require('../../middleware/rateLimit');

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
const PHOTON_URL = 'https://photon.komoot.io/api/';
const OVERPASS_MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
const USER_AGENT = 'LeadScout/1.0 (local business discovery)';

// Force IPv4 to prevent Node.js dual-stack/Happy Eyeballs IPv6 ENETUNREACH errors
const ipv4HttpsAgent = new https.Agent({
  family: 4,
  autoSelectFamily: false,
});

function extractSubErrors(err) {
  if (Array.isArray(err?.errors) && err.errors.length > 0) return err.errors;
  if (Array.isArray(err?.cause?.errors) && err.cause.errors.length > 0) return err.cause.errors;
  return null;
}

function formatOsmError(err) {
  if (!err) return 'Unknown error';
  const status = err.response?.status;
  const statusText = err.response?.statusText;
  const code = err.code;

  if (status) {
    const httpPart = statusText ? `HTTP ${status} ${statusText}` : `HTTP ${status}`;
    return code ? `${httpPart} (${code})` : httpPart;
  }

  const subErrors = extractSubErrors(err);
  if (subErrors) {
    const parts = [];
    for (const sub of subErrors) {
      const label = sub?.code || (sub?.message ? sub.message.split(';')[0].trim() : null);
      if (label && !parts.includes(label)) parts.push(label);
    }
    if (parts.length > 0) {
      return code && !parts.includes(code)
        ? `${code} (${parts.join(', ')})`
        : parts.join(', ');
    }
  }

  const rawMsg = typeof err.message === 'string' ? err.message.trim() : '';
  if (rawMsg.includes('; connect ')) {
    const firstSegment = rawMsg.split(';')[0].replace(/\s+-\s+Local\s+\([^)]*\)/g, '').trim();
    return code && !firstSegment.includes(code) ? `${code}: ${firstSegment}` : firstSegment;
  }

  if (code && rawMsg) {
    return rawMsg.includes(code) ? rawMsg : `${code}: ${rawMsg}`;
  }
  return rawMsg || code || String(err);
}

function getHostLabel(url) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

// Map common agency categories to OSM key=value tags
const OSM_CATEGORY_TAGS = {
  salon:       [['shop', 'hairdresser'], ['shop', 'beauty']],
  'hair salon':[['shop', 'hairdresser']],
  spa:         [['shop', 'beauty'], ['leisure', 'spa']],
  clinic:      [['amenity', 'clinic'], ['amenity', 'doctors'], ['healthcare', 'clinic']],
  hospital:    [['amenity', 'hospital']],
  dentist:     [['amenity', 'dentist'], ['healthcare', 'dentist']],
  dental:      [['amenity', 'dentist'], ['healthcare', 'dentist']],
  pharmacy:    [['amenity', 'pharmacy']],
  restaurant:  [['amenity', 'restaurant']],
  cafe:        [['amenity', 'cafe']],
  bakery:      [['shop', 'bakery']],
  bar:         [['amenity', 'bar'], ['amenity', 'pub']],
  gym:         [['leisure', 'fitness_centre'], ['leisure', 'sports_centre']],
  hotel:       [['tourism', 'hotel'], ['tourism', 'guest_house']],
  school:      [['amenity', 'school']],
  college:     [['amenity', 'college'], ['amenity', 'university']],
  coaching:    [['amenity', 'school'], ['office', 'educational_institution']],
  electronics: [['shop', 'electronics'], ['shop', 'mobile_phone'], ['shop', 'computer']],
  lawyer:      [['office', 'lawyer']],
  'interior designer': [['office', 'architect'], ['shop', 'interior_decoration']],
  'travel agency':     [['shop', 'travel_agency']],
  'jewellery shop':    [['shop', 'jewelry']],
  caterer:     [['amenity', 'restaurant'], ['craft', 'caterer']],
};

async function geocodeWithNominatim(locationText) {
  const res = await externalApiQueue(() =>
    axios.get(NOMINATIM_URL, {
      params: { q: locationText, format: 'json', limit: 1 },
      headers: { 'User-Agent': USER_AGENT },
      httpsAgent: ipv4HttpsAgent,
      timeout: 10000,
    })
  );
  const first = Array.isArray(res.data) ? res.data[0] : null;
  if (!first) return null;
  const lat = parseFloat(first.lat);
  const lng = parseFloat(first.lon);
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

async function geocodeWithPhoton(locationText) {
  const res = await externalApiQueue(() =>
    axios.get(PHOTON_URL, {
      params: { q: locationText, limit: 1 },
      headers: { 'User-Agent': USER_AGENT },
      httpsAgent: ipv4HttpsAgent,
      timeout: 10000,
    })
  );
  const coords = res.data?.features?.[0]?.geometry?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return null;
  // GeoJSON coordinates are [lng, lat]
  const lng = parseFloat(coords[0]);
  const lat = parseFloat(coords[1]);
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

async function geocodeLocation(locationText) {
  if (!locationText) return null;

  const providers = [
    { url: NOMINATIM_URL, run: geocodeWithNominatim },
    { url: PHOTON_URL, run: geocodeWithPhoton },
  ];

  let hadSuccess = false;
  const failures = [];

  for (const provider of providers) {
    const host = getHostLabel(provider.url);
    try {
      const coords = await provider.run(locationText);
      hadSuccess = true;
      if (coords) return coords;
    } catch (err) {
      const reason = formatOsmError(err);
      failures.push({ host, reason, err });
      console.warn(`[osm:geocode:${host}] failed: ${reason}`);
    }
  }

  if (hadSuccess) return null;

  const summary = failures.map(f => `${f.host} (${f.reason})`).join('; ');
  throw new Error(`Geocoding failed for "${locationText}": ${summary}`, {
    cause: failures[failures.length - 1]?.err,
  });
}

function buildOverpassQuery({ lat, lng, radiusMeters, category, limit }) {
  const key = (category || '').toLowerCase().trim();
  const tagPairs = OSM_CATEGORY_TAGS[key];
  const r = Math.min(Math.max(radiusMeters || 15000, 1000), 30000);

  let filters = '';
  if (tagPairs && tagPairs.length > 0) {
    filters = tagPairs
      .map(([k, v]) => `nwr["${k}"="${v}"]["name"](around:${r},${lat},${lng});`)
      .join('\n  ');
  } else {
    // Generic regex search across named shops/amenities/offices/craft/healthcare
    const safeCat = key.replace(/["\\]/g, '');
    filters = [
      `nwr["name"]["shop"](around:${r},${lat},${lng})["name"~"${safeCat}",i];`,
      `nwr["name"]["amenity"](around:${r},${lat},${lng})["name"~"${safeCat}",i];`,
      `nwr["name"]["office"](around:${r},${lat},${lng})["name"~"${safeCat}",i];`,
      `nwr["name"]["healthcare"](around:${r},${lat},${lng})["name"~"${safeCat}",i];`,
    ].join('\n  ');
  }

  return `[out:json][timeout:18];\n(\n  ${filters}\n);\nout center ${Math.min(limit * 3, 120)};`;
}

function formatOsmAddress(tags = {}) {
  const parts = [
    tags['addr:housenumber'],
    tags['addr:street'],
    tags['addr:suburb'] || tags['addr:neighbourhood'],
    tags['addr:city'] || tags['addr:town'] || tags['addr:village'],
    tags['addr:state'],
    tags['addr:postcode'],
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : tags['addr:full'] || undefined;
}

function pickWebsite(tags = {}) {
  const direct = tags.website || tags['contact:website'] || tags.url;
  if (direct) return direct.startsWith('http') ? direct : `https://${direct}`;
  const ig = tags['contact:instagram'] || tags.instagram;
  if (ig) return ig.startsWith('http') ? ig : `https://instagram.com/${ig.replace(/^@/, '')}`;
  const fb = tags['contact:facebook'] || tags.facebook;
  if (fb) return fb.startsWith('http') ? fb : `https://facebook.com/${fb}`;
  return null;
}

async function queryOverpassWithFallback(overpassQL) {
  const failures = [];

  for (const mirrorUrl of OVERPASS_MIRRORS) {
    const host = getHostLabel(mirrorUrl);
    try {
      const res = await externalApiQueue(() =>
        axios.post(mirrorUrl, `data=${encodeURIComponent(overpassQL)}`, {
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': USER_AGENT,
          },
          httpsAgent: ipv4HttpsAgent,
          timeout: 20000,
        })
      );
      if (typeof res?.data === 'string') {
        throw new Error('Unexpected non-JSON response from Overpass mirror');
      }
      return res;
    } catch (err) {
      const reason = formatOsmError(err);
      failures.push({ host, reason, err });
      console.warn(`[osm:overpass:${host}] failed: ${reason}`);
    }
  }

  const summary = failures.map(f => `${f.host} (${f.reason})`).join('; ');
  throw new Error(`All Overpass API mirrors failed: ${summary}`, {
    cause: failures[failures.length - 1]?.err,
  });
}

async function fetchOsmCandidates({ category, query, fullLocation, country, lat, lng, radius = 15000, limit = 20 }) {
  const searchTerm = category || query;
  if (!searchTerm) return [];

  let coords = (lat != null && lng != null) ? { lat, lng } : null;
  if (!coords && fullLocation) {
    coords = await geocodeLocation(fullLocation);
  }
  if (!coords) return [];

  const overpassQL = buildOverpassQuery({
    lat: coords.lat,
    lng: coords.lng,
    radiusMeters: radius,
    category: searchTerm,
    limit,
  });

  const res = await queryOverpassWithFallback(overpassQL);

  const elements = res.data?.elements || [];
  const candidates = [];

  for (const el of elements) {
    const tags = el.tags || {};
    if (!tags.name) continue;

    const elLat = el.lat ?? el.center?.lat;
    const elLng = el.lon ?? el.center?.lon;
    const phone = tags['contact:phone'] || tags.phone || tags['contact:mobile'] || tags.mobile || undefined;
    const email = tags['contact:email'] || tags.email || undefined;
    const websiteUrl = pickWebsite(tags);

    candidates.push({
      place_id: `osm:${el.type}/${el.id}`,
      name: tags.name,
      category: searchTerm,
      address: formatOsmAddress(tags) || fullLocation || undefined,
      country: tags['addr:country'] || country || undefined,
      phone,
      email: email ? email.toLowerCase().trim() : undefined,
      websiteUrl,
      lat: elLat,
      lng: elLng,
      openingHours: tags.opening_hours ? [tags.opening_hours] : [],
      source: 'openstreetmap',
      sourceUrl: `https://www.openstreetmap.org/${el.type}/${el.id}`,
      intentSignal: websiteUrl
        ? undefined
        : 'Listed on OpenStreetMap without a website',
    });
  }

  return candidates;
}

module.exports = {
  fetchOsmCandidates,
  geocodeLocation,
  queryOverpassWithFallback,
  formatOsmError,
  NOMINATIM_URL,
  PHOTON_URL,
  OVERPASS_MIRRORS,
  ipv4HttpsAgent,
};
