const assert = require('assert');
const axios = require('axios');
const Lead = require('../src/models/Lead');
const SeenPlace = require('../src/models/SeenPlace');
const placesController = require('../src/controllers/places.controller');
const {
  rankNoWebsiteByReviews,
  startNicheSwarm,
  getNicheSwarmStatus,
} = require('../src/services/nicheSwarm.service');

async function withStubs({ axiosPost, leadStubs, seenStubs, apiKey }, fn) {
  const origPost = axios.post;
  const origApiKey = process.env.GOOGLE_PLACES_API_KEY;
  const origLead = {
    find: Lead.find,
    deleteMany: Lead.deleteMany,
    bulkWrite: Lead.bulkWrite,
  };
  const origSeen = {
    find: SeenPlace.find,
    bulkWrite: SeenPlace.bulkWrite,
  };

  if (axiosPost) axios.post = axiosPost;
  if (apiKey !== undefined) process.env.GOOGLE_PLACES_API_KEY = apiKey;
  if (leadStubs) Object.assign(Lead, leadStubs);
  if (seenStubs) Object.assign(SeenPlace, seenStubs);

  try {
    return await fn();
  } finally {
    axios.post = origPost;
    if (origApiKey === undefined) {
      delete process.env.GOOGLE_PLACES_API_KEY;
    } else {
      process.env.GOOGLE_PLACES_API_KEY = origApiKey;
    }
    Object.assign(Lead, origLead);
    Object.assign(SeenPlace, origSeen);
  }
}

async function waitForSwarmCompletion(userId, timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const status = getNicheSwarmStatus(userId);
    if (!status.running) return status;
    await new Promise(r => setTimeout(r, 15));
  }
  throw new Error('Timed out waiting for niche swarm to finish');
}

function makeMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

async function testRankNoWebsiteByReviews() {
  const candidates = [
    { place_id: 'has_site', name: 'Has Website Co', websiteUrl: 'https://example.com', websiteStatus: 'HAS_WEBSITE', reviewCount: 500, rating: 4.9 },
    { place_id: 'has_url_unchecked', name: 'Unchecked With URL', websiteUrl: 'https://unchecked.com', reviewCount: 400, rating: 4.8 },
    { place_id: 'social', name: 'Instagram Only Salon', websiteUrl: 'https://instagram.com/salon', websiteStatus: 'SOCIAL_ONLY', reviewCount: 150, rating: 4.6 },
    { place_id: 'broken', name: 'Broken Site Clinic', websiteUrl: 'https://broken.example', websiteStatus: 'BROKEN', reviewCount: 80, rating: 4.4 },
    { place_id: 'no_web_low', name: 'Low Reviews Shop', websiteUrl: null, websiteStatus: 'NO_WEBSITE', reviewCount: 5, rating: 5.0 },
    { place_id: 'no_web_tie_low_rating', name: 'Tie Lower Rating', websiteUrl: null, websiteStatus: 'NO_WEBSITE', reviewCount: 90, rating: 4.1 },
    { place_id: 'no_web_tie_high_rating', name: 'Tie Higher Rating', websiteUrl: '', reviewCount: 90, rating: 4.9 },
    { place_id: 'no_web_top', name: 'Top Reviewed No Site', websiteUrl: null, reviewCount: 220, rating: 4.7 },
  ];

  // Strict NO_WEBSITE + minReviews + descending sort + rating tie-breaker + limit slicing
  const strictRanked = rankNoWebsiteByReviews(candidates, {
    minReviews: 20,
    perNicheLimit: 2,
    strictNoWebsite: true,
  });

  assert.deepStrictEqual(
    strictRanked.map(c => c.place_id),
    ['no_web_top', 'no_web_tie_high_rating'],
    'Strict mode must exclude HAS_WEBSITE/SOCIAL_ONLY/BROKEN/low-review and slice top 2 by reviewCount desc then rating desc'
  );

  // Strict mode with higher limit checks tie-breaker ordering explicitly
  const strictAllEligible = rankNoWebsiteByReviews(candidates, {
    minReviews: 20,
    perNicheLimit: 10,
    strictNoWebsite: true,
  });
  assert.deepStrictEqual(
    strictAllEligible.map(c => c.place_id),
    ['no_web_top', 'no_web_tie_high_rating', 'no_web_tie_low_rating'],
    'Strict mode must never include SOCIAL_ONLY, BROKEN, HAS_WEBSITE, or < minReviews'
  );

  // Non-strict mode includes NO_WEBSITE + SOCIAL_ONLY + BROKEN, still excludes HAS_WEBSITE
  const nonStrictRanked = rankNoWebsiteByReviews(candidates, {
    minReviews: 20,
    perNicheLimit: 10,
    strictNoWebsite: false,
  });
  assert.deepStrictEqual(
    nonStrictRanked.map(c => c.place_id),
    ['no_web_top', 'social', 'no_web_tie_high_rating', 'no_web_tie_low_rating', 'broken'],
    'Non-strict mode should include NO_WEBSITE/SOCIAL_ONLY/BROKEN while excluding HAS_WEBSITE'
  );
}

async function testStartAndStatusSwarmFlow() {
  const userId = 'swarm-test-user-1';
  const savedLeadDocs = [];
  const savedSeenOps = [];
  const deletedUsers = [];
  const queriesSeen = [];

  await withStubs(
    {
      apiKey: 'fake-google-places-key',
      axiosPost: async (url, body) => {
        queriesSeen.push(body.textQuery);
        await new Promise(r => setTimeout(r, 35));

        if (body.textQuery.startsWith('salon')) {
          return {
            data: {
              places: [
                {
                  id: 'gp_salon_has_site',
                  displayName: { text: 'Posh Salon With Website' },
                  formattedAddress: '10 Main St, Austin',
                  rating: 4.9,
                  userRatingCount: 500,
                  websiteUri: 'https://poshsalon.com',
                },
                {
                  id: 'gp_salon_low_rev',
                  displayName: { text: 'New Salon No Site' },
                  formattedAddress: '12 Main St, Austin',
                  rating: 5.0,
                  userRatingCount: 8,
                },
                {
                  id: 'gp_shared',
                  displayName: { text: 'Glow Beauty & Wellness' },
                  formattedAddress: '20 Oak Ave, Austin',
                  internationalPhoneNumber: '+1 512 555 0100',
                  rating: 4.6,
                  userRatingCount: 110,
                },
                {
                  id: 'gp_salon_top',
                  displayName: { text: 'Classic Cuts' },
                  formattedAddress: '30 Oak Ave, Austin',
                  internationalPhoneNumber: '+1 512 555 0101',
                  rating: 4.8,
                  userRatingCount: 240,
                },
              ],
            },
          };
        }

        if (body.textQuery.startsWith('clinic')) {
          return {
            data: {
              places: [
                {
                  id: 'gp_shared',
                  displayName: { text: 'Glow Beauty & Wellness' },
                  formattedAddress: '20 Oak Ave, Austin',
                  internationalPhoneNumber: '+1 512 555 0100',
                  rating: 4.6,
                  userRatingCount: 110,
                },
                {
                  id: 'gp_clinic_top',
                  displayName: { text: 'Apex Care Clinic' },
                  formattedAddress: '50 Pine Rd, Austin',
                  internationalPhoneNumber: '+1 512 555 0202',
                  rating: 4.7,
                  userRatingCount: 310,
                },
                {
                  id: 'gp_clinic_site',
                  displayName: { text: 'City Med Center' },
                  formattedAddress: '55 Pine Rd, Austin',
                  rating: 4.9,
                  userRatingCount: 900,
                  websiteUri: 'https://citymed.org',
                },
              ],
            },
          };
        }

        throw new Error(`Unexpected textQuery: ${body.textQuery}`);
      },
      seenStubs: {
        find: () => ({
          select: () => ({
            lean: async () => [{ place_id: 'gp_already_seen' }],
          }),
        }),
        bulkWrite: async (ops) => {
          savedSeenOps.push(...ops);
          return { ok: 1 };
        },
      },
      leadStubs: {
        find: () => ({
          select: () => ({
            lean: async () => [{ place_id: 'gp_old_lead', name: 'Old Archived Lead' }],
          }),
        }),
        deleteMany: async (filter) => {
          deletedUsers.push(filter.userId);
          return { deletedCount: 1 };
        },
        bulkWrite: async (ops) => {
          for (const op of ops) {
            savedLeadDocs.push(op.updateOne.update.$set);
          }
          return { ok: 1 };
        },
      },
    },
    async () => {
      const startRes = await startNicheSwarm({
        niches: ['salon', 'clinic'],
        location: 'Austin',
        state: 'Texas',
        perNicheLimit: 2,
        minReviews: 20,
        strictNoWebsite: true,
        userId,
      });

      assert.strictEqual(startRes.started, true);
      assert.strictEqual(startRes.state.running, true, 'Initial swarm state must be running: true');
      assert.strictEqual(startRes.state.totalNiches, 2);

      const midStatus = getNicheSwarmStatus(userId);
      assert.strictEqual(midStatus.running, true, 'Status should report running: true while workers execute');

      // While running, starting a second swarm for the same user must reject with 409
      const dupRes = makeMockRes();
      await placesController.swarmStart(
        {
          body: { niches: ['dentist'], location: 'Austin' },
          user: { _id: userId },
        },
        dupRes,
        (err) => { throw err; }
      );
      assert.strictEqual(dupRes.statusCode, 409, 'Concurrent swarmStart for same user must return 409');

      const finalStatus = await waitForSwarmCompletion(userId);
      assert.strictEqual(finalStatus.running, false, 'Swarm must transition to running: false');
      assert.strictEqual(finalStatus.error, null);
      assert.strictEqual(finalStatus.completedNiches, 2);
      assert.ok(finalStatus.finishedAt instanceof Date);

      assert.strictEqual(queriesSeen.length, 2, 'Both niche workers should query Google Places');
      assert.deepStrictEqual(deletedUsers, [userId], 'Existing leads should be cleared before saving swarm results');

      // Check worker summaries
      const salonWorker = finalStatus.workers.find(w => w.niche === 'salon');
      const clinicWorker = finalStatus.workers.find(w => w.niche === 'clinic');
      assert.strictEqual(salonWorker.status, 'done');
      assert.strictEqual(salonWorker.scanned, 4);
      assert.strictEqual(salonWorker.matched, 2);
      assert.strictEqual(salonWorker.topReviewCount, 240);

      assert.strictEqual(clinicWorker.status, 'done');
      assert.strictEqual(clinicWorker.scanned, 3);
      assert.strictEqual(clinicWorker.matched, 2);
      assert.strictEqual(clinicWorker.topReviewCount, 310);

      // Deduped across niches: gp_clinic_top (310), gp_salon_top (240), gp_shared (110) => 3 unique leads
      assert.strictEqual(finalStatus.totalLeadsSaved, 3);
      assert.deepStrictEqual(
        savedLeadDocs.map(d => d.place_id),
        ['gp_clinic_top', 'gp_salon_top', 'gp_shared'],
        'Should save deduped NO_WEBSITE leads sorted by highest reviewCount'
      );
      assert.ok(
        savedLeadDocs.every(d => d.websiteStatus === 'NO_WEBSITE' && d.websiteUrl === null),
        'All saved leads in strict mode must be NO_WEBSITE with null websiteUrl'
      );
      assert.ok(
        savedSeenOps.some(op => op.updateOne.filter.place_id === 'gp_old_lead'),
        'Old leads should be archived into SeenPlace'
      );
    }
  );
}

async function testControllerValidation() {
  // Missing niches -> 400
  {
    const res = makeMockRes();
    await placesController.swarmStart(
      { body: { location: 'Delhi' }, user: { _id: 'val-user' } },
      res,
      (err) => { throw err; }
    );
    assert.strictEqual(res.statusCode, 400, 'Missing niches must return 400');
    assert.ok(res.body.error.toLowerCase().includes('niche'));
  }

  // Empty niches array -> 400
  {
    const res = makeMockRes();
    await placesController.swarmStart(
      { body: { niches: [], location: 'Delhi' }, user: { _id: 'val-user' } },
      res,
      (err) => { throw err; }
    );
    assert.strictEqual(res.statusCode, 400, 'Empty niches array must return 400');
  }

  // Missing location (and country-only) -> 400
  {
    const res = makeMockRes();
    await placesController.swarmStart(
      { body: { niches: ['salon', 'clinic'], country: 'India' }, user: { _id: 'val-user' } },
      res,
      (err) => { throw err; }
    );
    assert.strictEqual(res.statusCode, 400, 'Country-only without city/state must return 400');
    assert.ok(res.body.error.toLowerCase().includes('location'));
  }
}

async function runTests() {
  await testRankNoWebsiteByReviews();
  await testStartAndStatusSwarmFlow();
  await testControllerValidation();
  console.log('ALL NICHE SWARM TESTS PASSED');
}

runTests().catch(err => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
