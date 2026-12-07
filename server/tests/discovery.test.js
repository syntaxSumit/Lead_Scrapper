const assert = require('assert');
const {
  deduplicateCandidates,
  interleaveBySource,
  VALID_SOURCES,
} = require('../src/services/discovery.service');
const { computeLeadScore } = require('../src/services/scoring.service');
const { fetchOsmCandidates } = require('../src/services/sources/osm.service');
const { fetchWebSocialCandidates } = require('../src/services/sources/webSocial.service');
const { fetchRedditCandidates } = require('../src/services/sources/reddit.service');
const placesController = require('../src/controllers/places.controller');

async function runTests() {
  // 1. Valid sources list
  assert.deepStrictEqual(
    VALID_SOURCES,
    ['google_maps', 'openstreetmap', 'web_social', 'reddit'],
    'VALID_SOURCES should include all 4 platforms'
  );

  // 2. Cross-platform deduplication & enrichment merge
  const raw = [
    {
      place_id: 'gp_1',
      name: 'Glow Salon',
      phone: '+91 98765 43210',
      websiteUrl: null,
      source: 'google_maps',
    },
    {
      place_id: 'osm:node/99',
      name: 'Glow Salon & Spa',
      phone: '09876543210', // same normalized 10 digits
      email: 'hello@glowsalon.in',
      source: 'openstreetmap',
    },
    {
      place_id: 'reddit:abc12',
      name: 'Looking for a web developer for my clinic',
      source: 'reddit',
      websiteStatus: 'NO_WEBSITE',
      intentSignal: 'Need a clean booking site for dental clinic',
    },
    {
      place_id: 'gp_seen',
      name: 'Already Seen Clinic',
      source: 'google_maps',
    },
  ];

  const deduped = deduplicateCandidates(raw, new Set(['gp_seen']));
  assert.strictEqual(deduped.length, 2, 'Should dedupe duplicate phone and skip seen ID');
  assert.strictEqual(deduped[0].source, 'google_maps', 'Primary source should win');
  assert.strictEqual(deduped[0].email, 'hello@glowsalon.in', 'Should enrich email from OSM duplicate');

  // 3. Round-robin interleaving across sources
  const interleaved = interleaveBySource([
    { place_id: '1', source: 'google_maps' },
    { place_id: '2', source: 'google_maps' },
    { place_id: '3', source: 'reddit' },
    { place_id: '4', source: 'openstreetmap' },
  ]);
  assert.deepStrictEqual(
    interleaved.map(x => x.source),
    ['google_maps', 'reddit', 'openstreetmap', 'google_maps'],
    'Should interleave round-robin across platforms'
  );

  // 4. Scoring checks for Reddit buyer-intent vs Google Maps
  const redditScore = computeLeadScore({
    name: 'Need website for bakery',
    source: 'reddit',
    websiteStatus: 'NO_WEBSITE',
    intentSignal: 'Need a website asap',
    category: 'bakery',
  });
  assert.ok(redditScore.leadScore >= 70, `Reddit intent lead should be >=70, got ${redditScore.leadScore}`);
  assert.strictEqual(redditScore.scoreLabel, 'HOT');

  const mapsScore = computeLeadScore({
    name: 'Smile Dental Clinic',
    source: 'google_maps',
    websiteStatus: 'NO_WEBSITE',
    rating: 4.7,
    reviewCount: 45,
    phone: '+919876543210',
    category: 'clinic',
  });
  assert.strictEqual(mapsScore.scoreLabel, 'HOT');

  // 5. Empty input edge cases on new source fetchers
  assert.deepStrictEqual(await fetchOsmCandidates({ category: '', query: '' }), []);
  assert.deepStrictEqual(await fetchWebSocialCandidates({ category: '', query: '' }), []);
  assert.strictEqual(typeof fetchRedditCandidates, 'function');

  // 6. Controller validation: reddit-only skips location requirement, google_maps requires location
  let statusCalled = null;
  let bodySent = null;
  const mockRes = {
    status(code) { statusCalled = code; return this; },
    json(payload) { bodySent = payload; return this; },
  };
  await placesController.search(
    { body: { category: 'salon', sources: ['google_maps'] }, user: { _id: 'u1' } },
    mockRes,
    (err) => { throw err; }
  );
  assert.strictEqual(statusCalled, 400);
  assert.ok(bodySent.error.includes('location'), 'Should require location when google_maps selected');

  console.log('ALL DISCOVERY TESTS PASSED');
}

runTests().catch(err => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
