const assert = require('assert');
const axios = require('axios');
const {
  deduplicateCandidates,
  interleaveBySource,
  VALID_SOURCES,
} = require('../src/services/discovery.service');
const { computeLeadScore } = require('../src/services/scoring.service');
const {
  fetchOsmCandidates,
  NOMINATIM_URL,
  PHOTON_URL,
  OVERPASS_MIRRORS,
  ipv4HttpsAgent,
} = require('../src/services/sources/osm.service');
const {
  fetchWebSocialCandidates,
  DDG_HTML_URL,
  DDG_LITE_URL,
  ipv4Agent: webSocialIpv4Agent,
} = require('../src/services/sources/webSocial.service');
const {
  fetchRedditCandidates,
  REDDIT_SEARCH_URL,
  OLD_REDDIT_SEARCH_URL,
  ipv4Agent: redditIpv4Agent,
} = require('../src/services/sources/reddit.service');
const placesController = require('../src/controllers/places.controller');

async function withAxiosStubs({ get, post }, fn) {
  const origGet = axios.get;
  const origPost = axios.post;
  if (get) axios.get = get;
  if (post) axios.post = post;
  try {
    return await fn();
  } finally {
    axios.get = origGet;
    axios.post = origPost;
  }
}

function makeDualStackAggregateError() {
  const err1 = Object.assign(new Error('connect ECONNREFUSED 162.55.144.139:443'), { code: 'ECONNREFUSED' });
  const err2 = Object.assign(new Error('connect ENETUNREACH 2a01:4f9:3051:3e48::2:443 - Local (:::0)'), { code: 'ENETUNREACH' });
  return Object.assign(new AggregateError([err1, err2], ''), { code: 'ECONNREFUSED' });
}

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

  // 7. OSM IPv4 agent, Photon geocoder fallback, Overpass mirror fallback & clean error formatting
  assert.strictEqual(ipv4HttpsAgent.options.family, 4, 'OSM httpsAgent must force IPv4 family: 4');
  {
    const getCalls = [];
    const postCalls = [];
    const osmResults = await withAxiosStubs(
      {
        get: async (url, config) => {
          getCalls.push({ url, config });
          assert.strictEqual(config?.httpsAgent?.options?.family, 4, 'OSM geocode must use IPv4 agent');
          if (url === NOMINATIM_URL) {
            throw makeDualStackAggregateError();
          }
          if (url === PHOTON_URL) {
            return {
              data: {
                features: [{ geometry: { coordinates: [77.209, 28.6139] } }], // [lng, lat]
              },
            };
          }
          throw new Error(`Unexpected GET url: ${url}`);
        },
        post: async (url, data, config) => {
          postCalls.push({ url, config });
          assert.strictEqual(config?.httpsAgent?.options?.family, 4, 'OSM Overpass must use IPv4 agent');
          if (url === OVERPASS_MIRRORS[0]) {
            throw makeDualStackAggregateError();
          }
          if (url === OVERPASS_MIRRORS[1]) {
            return {
              data: {
                elements: [
                  {
                    type: 'node',
                    id: 101,
                    lat: 28.614,
                    lon: 77.21,
                    tags: { name: 'Luxe Hair Studio', phone: '+91 98111 22334' },
                  },
                ],
              },
            };
          }
          throw new Error(`Unexpected POST url: ${url}`);
        },
      },
      () => fetchOsmCandidates({ category: 'salon', fullLocation: 'New Delhi, India', country: 'India' })
    );

    assert.deepStrictEqual(
      getCalls.map(c => c.url),
      [NOMINATIM_URL, PHOTON_URL],
      'OSM should fall back from Nominatim to Photon'
    );
    assert.deepStrictEqual(
      postCalls.map(c => c.url),
      [OVERPASS_MIRRORS[0], OVERPASS_MIRRORS[1]],
      'OSM should fall back from primary Overpass mirror to secondary mirror'
    );
    assert.strictEqual(osmResults.length, 1);
    assert.strictEqual(osmResults[0].place_id, 'osm:node/101');
    assert.strictEqual(osmResults[0].source, 'openstreetmap');
    assert.strictEqual(osmResults[0].lat, 28.614);
    assert.strictEqual(osmResults[0].lng, 77.21);
    assert.strictEqual(osmResults[0].intentSignal, 'Listed on OpenStreetMap without a website');

    // All Overpass mirrors failing should throw a concise formatted error (no raw AggregateError dump)
    await assert.rejects(
      () =>
        withAxiosStubs(
          {
            post: async () => {
              throw makeDualStackAggregateError();
            },
          },
          () => fetchOsmCandidates({ category: 'salon', lat: 28.6139, lng: 77.209 })
        ),
      (err) => {
        assert.ok(err.message.includes('All Overpass API mirrors failed:'));
        assert.ok(err.message.includes('ECONNREFUSED'));
        assert.ok(err.message.includes('ENETUNREACH'));
        return true;
      }
    );
  }

  // 8. Reddit IPv4 agent & fallback to old.reddit.com on 403 and network errors
  assert.strictEqual(redditIpv4Agent.options.family, 4, 'Reddit httpsAgent must force IPv4 family: 4');
  {
    const redditCalls = [];
    const redditResults = await withAxiosStubs(
      {
        get: async (url, config) => {
          redditCalls.push({ url, config });
          assert.strictEqual(config?.httpsAgent?.options?.family, 4, 'Reddit request must use IPv4 agent');
          if (url === REDDIT_SEARCH_URL) {
            return { status: 403, data: {} };
          }
          if (url === OLD_REDDIT_SEARCH_URL) {
            return {
              status: 200,
              data: {
                data: {
                  children: [
                    {
                      data: {
                        id: 'rpost1',
                        title: 'Looking for a web developer for my bakery',
                        selftext: 'Need a website asap, email owner@freshbake.in',
                        subreddit: 'smallbusiness',
                        author: 'bakeryowner',
                        permalink: '/r/smallbusiness/comments/rpost1/looking_for_a_web_developer/',
                      },
                    },
                  ],
                },
              },
            };
          }
          throw new Error(`Unexpected Reddit url: ${url}`);
        },
      },
      () => fetchRedditCandidates({ category: 'bakery' })
    );

    assert.deepStrictEqual(
      redditCalls.map(c => c.url),
      [REDDIT_SEARCH_URL, OLD_REDDIT_SEARCH_URL],
      'Reddit should fall back to old.reddit.com on 403'
    );
    assert.strictEqual(redditResults.length, 1);
    assert.strictEqual(redditResults[0].place_id, 'reddit:rpost1');
    assert.strictEqual(redditResults[0].source, 'reddit');
    assert.strictEqual(redditResults[0].websiteStatus, 'NO_WEBSITE');
    assert.strictEqual(redditResults[0].email, 'owner@freshbake.in');

    // Network error on www.reddit.com should also fall back to old.reddit.com, and total failure returns []
    const netCalls = [];
    const netFallback = await withAxiosStubs(
      {
        get: async (url) => {
          netCalls.push(url);
          if (url === REDDIT_SEARCH_URL) throw makeDualStackAggregateError();
          return { status: 200, data: { data: { children: [] } } };
        },
      },
      () => fetchRedditCandidates({ category: 'clinic' })
    );
    assert.deepStrictEqual(netCalls, [REDDIT_SEARCH_URL, OLD_REDDIT_SEARCH_URL]);
    assert.deepStrictEqual(netFallback, []);

    const allFailReddit = await withAxiosStubs(
      {
        get: async () => {
          throw makeDualStackAggregateError();
        },
      },
      () => fetchRedditCandidates({ category: 'clinic' })
    );
    assert.deepStrictEqual(allFailReddit, [], 'Reddit should degrade gracefully to [] when all endpoints fail');
  }

  // 9. WebSocial IPv4 agent, DuckDuckGo Lite fallback, and challenge/failure graceful handling
  assert.strictEqual(webSocialIpv4Agent.options.family, 4, 'WebSocial httpsAgent must force IPv4 family: 4');
  {
    const ddgCalls = [];
    const liteHtml = `
      <html><body>
        <table>
          <tr><td><a class="result-link" href="https://www.instagram.com/velvetbakes/">Velvet Bakes - Instagram</a></td></tr>
          <tr><td class="result-snippet">Artisan cakes in Pune. Call +91 98220 11223 or email hello@velvetbakes.in</td></tr>
        </table>
      </body></html>
    `;
    const webResults = await withAxiosStubs(
      {
        post: async (url, body, config) => {
          ddgCalls.push({ url, config });
          assert.strictEqual(config?.httpsAgent?.options?.family, 4, 'WebSocial must use IPv4 agent');
          if (url === DDG_HTML_URL) {
            throw makeDualStackAggregateError();
          }
          if (url === DDG_LITE_URL) {
            return { status: 200, data: liteHtml };
          }
          throw new Error(`Unexpected WebSocial url: ${url}`);
        },
      },
      () => fetchWebSocialCandidates({ category: 'bakery', fullLocation: 'Pune', limit: 5 })
    );

    assert.strictEqual(ddgCalls[0].url, DDG_HTML_URL);
    assert.strictEqual(ddgCalls[1].url, DDG_LITE_URL);
    assert.strictEqual(webResults.length, 1);
    assert.strictEqual(webResults[0].source, 'web_social');
    assert.strictEqual(webResults[0].websiteUrl, 'https://www.instagram.com/velvetbakes/');
    assert.strictEqual(webResults[0].websiteStatus, 'SOCIAL_ONLY');
    assert.strictEqual(webResults[0].phone, '+91 98220 11223');
    assert.strictEqual(webResults[0].email, 'hello@velvetbakes.in');

    // Challenge/captcha page should be skipped gracefully with []
    const challengeResults = await withAxiosStubs(
      {
        post: async (url) => {
          if (url === DDG_HTML_URL) return { status: 503, data: 'Service unavailable' };
          return { status: 200, data: '<div class="anomaly-modal">Please solve captcha</div>' };
        },
      },
      () => fetchWebSocialCandidates({ category: 'bakery', fullLocation: 'Pune' })
    );
    assert.deepStrictEqual(challengeResults, [], 'WebSocial should return [] cleanly on challenge page');

    // Total network failure should degrade gracefully with []
    const failedWebResults = await withAxiosStubs(
      {
        post: async () => {
          throw makeDualStackAggregateError();
        },
      },
      () => fetchWebSocialCandidates({ category: 'bakery', fullLocation: 'Pune' })
    );
    assert.deepStrictEqual(failedWebResults, [], 'WebSocial should return [] cleanly when all endpoints fail');
  }

  console.log('ALL DISCOVERY TESTS PASSED');
}

runTests().catch(err => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
