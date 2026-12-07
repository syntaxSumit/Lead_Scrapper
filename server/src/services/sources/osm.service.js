const axios = require('axios');
const { externalApiQueue } = require('../../middleware/rateLimit');

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
const USER_AGENT = 'LeadScout/1.0 (local business discovery)';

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

async function geocodeLocation(locationText) {
  if (!locationText) return null;
  const res = await externalApiQueue(() =>
    axios.get(NOMINATIM_URL, {
      params: { q: locationText, format: 'json', limit: 1 },
      headers: { 'User-Agent': USER_AGENT },
      timeout: 10000,
    })
  );
  const first = res.data?.[0];
  if (!first) return null;
  return { lat: parseFloat(first.lat), lng: parseFloat(first.lon) };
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

  const res = await externalApiQueue(() =>
    axios.post(OVERPASS_URL, `data=${encodeURIComponent(overpassQL)}`, {
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': USER_AGENT,
      },
      timeout: 20000,
    })
  );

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

module.exports = { fetchOsmCandidates };
