const assert = require('assert');
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const mongoose = require('mongoose');
const { OAuth2Client } = require('google-auth-library');

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  process.env.JWT_SECRET = 'test-secret-key-with-at-least-32-chars';
}

const User = require('../src/models/User');
const Lead = require('../src/models/Lead');
const SeenPlace = require('../src/models/SeenPlace');
const SavedSearch = require('../src/models/SavedSearch');
const authController = require('../src/controllers/auth.controller');
const authRouter = require('../src/routes/auth');
const leadsController = require('../src/controllers/leads.controller');
const placesController = require('../src/controllers/places.controller');
const whatsappController = require('../src/controllers/whatsapp.controller');
const { connectDB } = require('../src/config/db');
const { detectWebsiteInfo, isSocialOrDirectoryUrl } = require('../src/services/websiteDetect.service');
const { fetchWebSocialCandidates, DDG_HTML_URL } = require('../src/services/sources/webSocial.service');
const { fetchRedditCandidates, REDDIT_SEARCH_URL } = require('../src/services/sources/reddit.service');
const { fetchGooglePlacesCandidates, buildFullLocation } = require('../src/services/places.service');
const { discoverLeads } = require('../src/services/discovery.service');
const { startNicheSwarm, getNicheSwarmStatus } = require('../src/services/nicheSwarm.service');
const whatsappService = require('../src/services/whatsapp.service');

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.body = data;
      return this;
    },
  };
}

async function testUserModelAndAuth() {
  // 1. User schema: password optional for google, required for local, comparePassword safe
  const googleDoc = new User({
    authProvider: 'google',
    googleId: 'sub-123',
    email: 'guser@gmail.com',
    name: 'Google User',
  });
  assert.strictEqual(googleDoc.validateSync(), undefined, 'Google user should validate without password');
  assert.strictEqual(await googleDoc.comparePassword('anything'), false, 'comparePassword on passwordless user must return false');

  const badLocalDoc = new User({
    authProvider: 'local',
    email: 'local@example.com',
    name: 'Local User',
  });
  const localErr = badLocalDoc.validateSync();
  assert.ok(localErr?.errors?.password, 'Local user without password must fail validation');

  // 2. GET /api/auth/config
  const origClientId = process.env.GOOGLE_CLIENT_ID;
  try {
    delete process.env.GOOGLE_CLIENT_ID;
    {
      const res = makeRes();
      await authController.getAuthConfig({}, res);
      assert.strictEqual(res.body.googleClientId, null);
    }
    process.env.GOOGLE_CLIENT_ID = 'test-google-client-id.apps.googleusercontent.com';
    {
      const res = makeRes();
      await authController.getAuthConfig({}, res);
      assert.strictEqual(res.body.googleClientId, 'test-google-client-id.apps.googleusercontent.com');
    }
  } finally {
    if (origClientId === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = origClientId;
  }

  // 3. POST /api/auth/google (503 when unconfigured, 401 unverified, 200 new/existing user)
  const origVerify = OAuth2Client.prototype.verifyIdToken;
  const origUserFindOne = User.findOne;
  const origUserCreate = User.create;
  try {
    delete process.env.GOOGLE_CLIENT_ID;
    {
      const res = makeRes();
      await authController.googleLogin({ body: { credential: 'abc' } }, res, (e) => { throw e; });
      assert.strictEqual(res.statusCode, 503);
      assert.ok(res.body.error.includes('GOOGLE_CLIENT_ID'));
    }

    process.env.GOOGLE_CLIENT_ID = 'test-client-id';

    {
      const res = makeRes();
      await authController.googleLogin({ body: {} }, res, (e) => { throw e; });
      assert.strictEqual(res.statusCode, 400);
    }

    OAuth2Client.prototype.verifyIdToken = async () => ({
      getPayload: () => ({
        sub: 'g-sub-1',
        email: 'unverified@gmail.com',
        email_verified: false,
      }),
    });
    {
      const res = makeRes();
      await authController.googleLogin({ body: { credential: 'tok-unverified' } }, res, (e) => { throw e; });
      assert.strictEqual(res.statusCode, 401);
    }

    OAuth2Client.prototype.verifyIdToken = async () => ({
      getPayload: () => ({
        sub: 'g-sub-2',
        email: 'Aarav.Sharma@gmail.com',
        email_verified: true,
        name: 'Aarav Sharma',
        picture: 'https://lh3.googleusercontent.com/a/avatar.png',
      }),
    });
    let createdPayload = null;
    User.findOne = async () => null;
    User.create = async (doc) => {
      createdPayload = doc;
      return {
        _id: new mongoose.Types.ObjectId(),
        ...doc,
        toJSON() {
          const copy = { ...this };
          delete copy.password;
          return copy;
        },
      };
    };
    {
      const res = makeRes();
      await authController.googleLogin({ body: { credential: 'tok-valid' } }, res, (e) => { throw e; });
      assert.strictEqual(res.statusCode, 200);
      assert.ok(res.body.token, 'Google login should return JWT');
      assert.strictEqual(createdPayload.authProvider, 'google');
      assert.strictEqual(createdPayload.googleId, 'g-sub-2');
      assert.strictEqual(createdPayload.email, 'aarav.sharma@gmail.com');
      assert.strictEqual(createdPayload.senderName, '');
      assert.strictEqual(createdPayload.senderNameConfirmed, false);
    }

    // Existing local user linking Google account keeps existing senderName/senderNameConfirmed
    let savedExisting = false;
    const existingUser = {
      _id: new mongoose.Types.ObjectId(),
      email: 'aarav.sharma@gmail.com',
      name: 'Aarav',
      authProvider: 'local',
      senderName: 'Aarav S.',
      senderNameConfirmed: true,
      password: 'hashed-password',
      async save() { savedExisting = true; return this; },
      toJSON() { const c = { ...this }; delete c.password; return c; },
    };
    User.findOne = async () => existingUser;
    {
      const res = makeRes();
      await authController.googleLogin({ body: { idToken: 'tok-link' } }, res, (e) => { throw e; });
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(savedExisting, true);
      assert.strictEqual(existingUser.googleId, 'g-sub-2');
      assert.strictEqual(res.body.user.senderName, 'Aarav S.');
      assert.strictEqual(res.body.user.senderNameConfirmed, true);
      assert.strictEqual(res.body.user.password, undefined);
    }

    // Login on legacy user doc missing senderName/senderNameConfirmed normalizes both fields
    User.findOne = async () => ({
      _id: new mongoose.Types.ObjectId(),
      email: 'legacy@example.com',
      name: 'Legacy User',
      password: 'hashed-password',
      async comparePassword() { return true; },
      toJSON() { return { _id: this._id, email: this.email, name: this.name }; },
    });
    {
      const res = makeRes();
      await authController.login({ body: { email: 'legacy@example.com', password: 'password123' } }, res, (e) => { throw e; });
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(res.body.user.senderName, '');
      assert.strictEqual(res.body.user.senderNameConfirmed, false);
    }
    {
      const res = makeRes();
      await authController.me({ user: { _id: new mongoose.Types.ObjectId(), email: 'legacy@example.com', name: 'Legacy User' } }, res);
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(res.body.senderName, '');
      assert.strictEqual(res.body.senderNameConfirmed, false);
    }

    // Login on Google-only account (no password) must return 401, not 500
    User.findOne = async () => new User({
      authProvider: 'google',
      googleId: 'g-sub-2',
      email: 'aarav.sharma@gmail.com',
      name: 'Aarav',
    });
    {
      const res = makeRes();
      await authController.login({ body: { email: 'aarav.sharma@gmail.com', password: 'password123' } }, res, (e) => { throw e; });
      assert.strictEqual(res.statusCode, 401);
    }

    // Register validates name length & sets senderName/senderNameConfirmed
    {
      const res = makeRes();
      await authController.register({
        body: { name: 'x'.repeat(81), email: 'long@example.com', password: 'password123' },
      }, res, (e) => { throw e; });
      assert.strictEqual(res.statusCode, 400);
    }
    User.findOne = async () => null;
    {
      let regDoc = null;
      User.create = async (doc) => {
        regDoc = doc;
        return { _id: new mongoose.Types.ObjectId(), ...doc, toJSON() { const c = { ...this }; delete c.password; return c; } };
      };
      const res = makeRes();
      await authController.register({
        body: { name: '  Priya\n Verma  ', email: 'priya@example.com', password: 'password123' },
      }, res, (e) => { throw e; });
      assert.strictEqual(res.statusCode, 201);
      assert.strictEqual(regDoc.name, 'Priya Verma');
      assert.strictEqual(regDoc.senderName, 'Priya Verma');
      assert.strictEqual(regDoc.senderNameConfirmed, true);
      assert.strictEqual(regDoc.authProvider, 'local');
    }
  } finally {
    OAuth2Client.prototype.verifyIdToken = origVerify;
    User.findOne = origUserFindOne;
    User.create = origUserCreate;
    if (origClientId === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = origClientId;
  }

  // 4. PATCH /api/auth/me updateProfile & routes/auth.js independent limiters
  const origFindById = User.findById;
  try {
    const uid = new mongoose.Types.ObjectId();
    const doc = {
      _id: uid,
      email: 'g@gmail.com',
      name: '',
      senderName: '',
      senderNameConfirmed: false,
      password: 'secret-hash-never-returned',
      async save() { return this; },
      toJSON() { const c = { ...this }; delete c.password; return c; },
    };
    User.findById = async () => doc;

    {
      const res = makeRes();
      await authController.updateProfile({ user: { _id: uid }, body: { senderName: '  \n\t ' } }, res, (e) => { throw e; });
      assert.strictEqual(res.statusCode, 400);
    }
    {
      const res = makeRes();
      await authController.updateProfile({ user: { _id: uid }, body: { senderName: 'Rohan\nKapoor' } }, res, (e) => { throw e; });
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(res.body.senderName, 'Rohan Kapoor');
      assert.strictEqual(res.body.name, 'Rohan Kapoor');
      assert.strictEqual(res.body.senderNameConfirmed, true);
      assert.strictEqual(res.body.password, undefined);
    }
  } finally {
    User.findById = origFindById;
  }

  // Check routes/auth.js mounts independent limiters and endpoints
  const routeLayers = authRouter.stack.filter(l => l.route);
  const paths = routeLayers.map(l => `${Object.keys(l.route.methods).join(',').toUpperCase()} ${l.route.path}`);
  assert.ok(paths.includes('GET /config'));
  assert.ok(paths.includes('POST /google'));
  assert.ok(paths.includes('PATCH /me'));
  assert.ok(paths.includes('PATCH /profile'));
  const loginLayer = routeLayers.find(l => l.route.path === '/login' && l.route.methods.post);
  const regLayer = routeLayers.find(l => l.route.path === '/register' && l.route.methods.post);
  const googleLayer = routeLayers.find(l => l.route.path === '/google' && l.route.methods.post);
  assert.notStrictEqual(loginLayer.route.stack[0].handle, regLayer.route.stack[0].handle, 'login and register must use separate rate limiters');
  assert.notStrictEqual(googleLayer.route.stack[0].handle, loginLayer.route.stack[0].handle, 'google and login must use separate rate limiters');
}

async function testLeadDbAndControllers() {
  // Lead schema: userId required, senderName supported on outreach & pitchPlaybook
  const missingUserLead = new Lead({ place_id: 'p1', name: 'No User Biz' });
  assert.ok(missingUserLead.validateSync()?.errors?.userId, 'Lead without userId must fail validation');

  const validLead = new Lead({
    place_id: 'p2',
    name: 'Valid Biz',
    userId: new mongoose.Types.ObjectId(),
    outreach: { whatsapp: 'hi', senderName: 'Aarav' },
    pitchPlaybook: { firstMessage: 'hello', senderName: 'Aarav' },
  });
  assert.strictEqual(validLead.validateSync(), undefined);
  assert.strictEqual(validLead.outreach.senderName, 'Aarav');
  assert.strictEqual(validLead.pitchPlaybook.senderName, 'Aarav');

  // db.js validates MONGODB_URI
  const origUri = process.env.MONGODB_URI;
  try {
    delete process.env.MONGODB_URI;
    await assert.rejects(() => connectDB(), /MONGODB_URI/i);
  } finally {
    if (origUri === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = origUri;
  }

  // leads.controller.js: search matches multiple fields, email validation allows clearing, bulkDelete allows up to 500
  const origFind = Lead.find;
  const origCount = Lead.countDocuments;
  const origFindOneAndUpdate = Lead.findOneAndUpdate;
  const origDeleteMany = Lead.deleteMany;
  try {
    let capturedFilter = null;
    Lead.find = (filter) => {
      capturedFilter = filter;
      return {
        sort() { return this; },
        skip() { return this; },
        limit() { return this; },
        lean: async () => [],
      };
    };
    Lead.countDocuments = async () => 0;

    const getRes = makeRes();
    await leadsController.getLeads({
      user: { _id: new mongoose.Types.ObjectId() },
      query: { search: 'dentist' },
    }, getRes, (e) => { throw e; });
    assert.strictEqual(getRes.statusCode, 200);
    assert.ok(Array.isArray(capturedFilter.$or), 'search should use $or across multiple fields');
    assert.strictEqual(capturedFilter.$or.length, 5);

    const lid = new mongoose.Types.ObjectId().toString();
    {
      const res = makeRes();
      await leadsController.updateLead({
        user: { _id: new mongoose.Types.ObjectId() },
        params: { id: lid },
        body: { email: 'not-an-email' },
      }, res, (e) => { throw e; });
      assert.strictEqual(res.statusCode, 400);
    }

    let capturedUpdate = null;
    Lead.findOneAndUpdate = async (_filter, update) => {
      capturedUpdate = update;
      return { _id: lid, ...update };
    };
    {
      const res = makeRes();
      await leadsController.updateLead({
        user: { _id: new mongoose.Types.ObjectId() },
        params: { id: lid },
        body: { email: '' },
      }, res, (e) => { throw e; });
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(capturedUpdate.email, null, 'Empty string should clear email to null');
    }

    // bulk-delete 250 valid IDs passes, 501 fails
    let deletedIdsCount = 0;
    Lead.deleteMany = async (q) => {
      deletedIdsCount = q._id.$in.length;
      return { deletedCount: deletedIdsCount };
    };
    const ids250 = Array.from({ length: 250 }, () => new mongoose.Types.ObjectId().toString());
    {
      const res = makeRes();
      await leadsController.deleteSelectedLeads({
        user: { _id: new mongoose.Types.ObjectId() },
        body: { ids: ids250 },
      }, res, (e) => { throw e; });
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(deletedIdsCount, 250);
    }
    const ids501 = Array.from({ length: 501 }, () => new mongoose.Types.ObjectId().toString());
    {
      const res = makeRes();
      await leadsController.deleteSelectedLeads({
        user: { _id: new mongoose.Types.ObjectId() },
        body: { ids: ids501 },
      }, res, (e) => { throw e; });
      assert.strictEqual(res.statusCode, 400);
    }
  } finally {
    Lead.find = origFind;
    Lead.countDocuments = origCount;
    Lead.findOneAndUpdate = origFindOneAndUpdate;
    Lead.deleteMany = origDeleteMany;
  }

  // places.controller.js saveSearch with non-object filters & country
  const origSavedCreate = SavedSearch.create;
  try {
    let savedDoc = null;
    SavedSearch.create = async (doc) => { savedDoc = doc; return doc; };
    const res = makeRes();
    await placesController.saveSearch({
      user: { _id: new mongoose.Types.ObjectId() },
      body: {
        name: 'Pune Salons',
        location: 'Pune',
        country: 'India',
        lat: null,
        lng: '',
        filters: 'evil-string-filter',
      },
    }, res, (e) => { throw e; });
    assert.strictEqual(res.statusCode, 201);
    assert.strictEqual(savedDoc.country, 'India');
    assert.deepStrictEqual(savedDoc.filters, {}, 'Non-object filters and null/empty lat/lng must not pollute filters');
  } finally {
    SavedSearch.create = origSavedCreate;
  }
}

async function testWebsiteDetectAndSources() {
  // Normal domains containing x.com substring must NOT be SOCIAL_ONLY
  for (const url of ['https://apex.com', 'https://max.com/shop', 'https://phoenix.com', 'https://example.com/?ref=x.com']) {
    assert.strictEqual(isSocialOrDirectoryUrl(url), false, `Expected ${url} not to be social/directory`);
  }
  for (const url of ['https://x.com/mybiz', 'https://m.facebook.com/biz', 'https://www.instagram.com/biz/', 'https://wa.me/919876543210']) {
    assert.strictEqual(isSocialOrDirectoryUrl(url), true, `Expected ${url} to be social/directory`);
  }
  const apexInfo = await detectWebsiteInfo('https://x.com/test');
  assert.strictEqual(apexInfo.status, 'SOCIAL_ONLY');

  // WebSocial must not mark apex.com as SOCIAL_ONLY
  const origPost = axios.post;
  const origGet = axios.get;
  try {
    axios.post = async (url) => {
      if (url === DDG_HTML_URL) {
        return {
          status: 200,
          data: `
            <div class="result">
              <a class="result__a" href="https://apex.com">Apex Dental Studio</a>
              <span class="result__snippet">Call +91 98220 11223</span>
            </div>
          `,
        };
      }
      return { status: 200, data: '<html></html>' };
    };
    const webResults = await fetchWebSocialCandidates({ category: 'dental', fullLocation: 'Pune', country: 'India' });
    assert.strictEqual(webResults.length, 1);
    assert.strictEqual(webResults[0].websiteStatus, undefined, 'apex.com must not be pre-marked SOCIAL_ONLY');
    assert.strictEqual(webResults[0].country, 'India');

    // Reddit: SELLER_POST_RE checked in selftext & trailing punctuation stripped from URL
    axios.get = async (url) => {
      if (url === REDDIT_SEARCH_URL) {
        return {
          status: 200,
          data: {
            data: {
              children: [
                {
                  data: {
                    id: 'seller_in_body',
                    title: 'Looking for a website client? Here is my post',
                    selftext: 'Offering web design services! Need a website? Hire me now.',
                    subreddit: 'forhire',
                    author: 'dev1',
                    permalink: '/r/forhire/comments/seller_in_body/',
                  },
                },
                {
                  data: {
                    id: 'buyer_with_punct_url',
                    title: 'Looking for a web developer for my clinic',
                    selftext: 'Our current site is https://smileclinic.in., please help rebuild it!',
                    subreddit: 'smallbusiness',
                    author: 'clinic1',
                    permalink: '/r/smallbusiness/comments/buyer_with_punct_url/',
                  },
                },
              ],
            },
          },
        };
      }
      return { status: 200, data: { data: { children: [] } } };
    };
    const redditResults = await fetchRedditCandidates({ category: 'clinic', country: 'India' });
    assert.strictEqual(redditResults.length, 1, 'Seller post in selftext must be filtered out');
    assert.strictEqual(redditResults[0].place_id, 'reddit:buyer_with_punct_url');
    assert.strictEqual(redditResults[0].websiteUrl, 'https://smileclinic.in/');
  } finally {
    axios.post = origPost;
    axios.get = origGet;
  }
}

async function testPlacesDiscoveryAndSwarmFixes() {
  const origPost = axios.post;
  const origGet = axios.get;
  const origKey = process.env.GOOGLE_PLACES_API_KEY;
  const origLeadFind = Lead.find;
  const origLeadDeleteMany = Lead.deleteMany;
  const origLeadBulkWrite = Lead.bulkWrite;
  const origSeenFind = SeenPlace.find;
  const origSeenBulkWrite = SeenPlace.bulkWrite;
  const dnsPromises = require('dns').promises;
  const origDnsLookup = dnsPromises.lookup;

  try {
    process.env.GOOGLE_PLACES_API_KEY = 'fake-key';
    dnsPromises.lookup = async () => [{ address: '93.184.216.34', family: 4 }];

    // 1. places.service.js: lat/lng + !useNearby still includes fullLocation & country
    let capturedBody = null;
    axios.post = async (_url, body) => {
      capturedBody = body;
      return {
        data: {
          places: [{ id: 'gp_1', displayName: { text: 'Test Cafe' }, formattedAddress: 'MG Road, Pune' }],
        },
      };
    };
    const { fullLocation } = buildFullLocation('Pune', 'Maharashtra', 'India');
    assert.strictEqual(fullLocation, 'Pune, Maharashtra, India');
    const cands = await fetchGooglePlacesCandidates({
      query: 'specialty cafe',
      category: 'cafe',
      fullLocation: 'Pune, Maharashtra',
      country: 'India',
      lat: 18.52,
      lng: 73.85,
      limit: 5,
    });
    assert.ok(capturedBody.textQuery.includes('Pune, Maharashtra, India'), `Expected location & country in textQuery, got: ${capturedBody.textQuery}`);
    assert.strictEqual(cands[0].country, 'India');

    // 2. discovery.service.js: probes beyond targetLimit * 2 when onlyNeedWebsite=true, and doesn't wipe on 0 leads
    let deleteCalled = 0;
    Lead.find = () => ({ sort() { return this; }, lean: async () => [], select() { return { lean: async () => [] }; } });
    Lead.deleteMany = async () => { deleteCalled++; return { deletedCount: 0 }; };
    Lead.bulkWrite = async () => ({ ok: 1 });
    SeenPlace.find = () => ({ select() { return { lean: async () => [] }; } });
    SeenPlace.bulkWrite = async () => ({ ok: 1 });

    // 0 leads returned -> must NOT wipe existing leads
    axios.post = async () => ({ data: { places: [] } });
    const emptyDiscovery = await discoverLeads({
      category: 'salon',
      location: 'Pune',
      userId: 'disc-empty-user',
      limit: 5,
    });
    assert.deepStrictEqual(emptyDiscovery.leads, []);
    assert.strictEqual(deleteCalled, 0, 'Discovery returning 0 leads must not delete existing leads');

    // 20 HAS_WEBSITE followed by 3 NO_WEBSITE with targetLimit=3, onlyNeedWebsite=true
    const places23 = [
      ...Array.from({ length: 20 }, (_, i) => ({
        id: `has_${i}`,
        displayName: { text: `Biz Site ${i}` },
        formattedAddress: 'Pune',
        websiteUri: `https://site${i}.example.com`,
      })),
      ...Array.from({ length: 3 }, (_, i) => ({
        id: `nosite_${i}`,
        displayName: { text: `No Site Biz ${i}` },
        formattedAddress: 'Pune',
      })),
    ];
    axios.post = async () => ({ data: { places: places23 } });
    axios.get = async () => ({ status: 200, data: '<html>ok</html>' });

    const savedDocs = [];
    Lead.bulkWrite = async (ops) => {
      savedDocs.push(...ops.map(o => o.updateOne.update.$set));
      return { ok: 1 };
    };
    const foundDiscovery = await discoverLeads({
      category: 'salon',
      location: 'Pune',
      userId: 'disc-deep-probe-user',
      limit: 3,
      onlyNeedWebsite: true,
    });
    assert.strictEqual(savedDocs.length, 3);
    assert.deepStrictEqual(
      savedDocs.map(d => d.place_id),
      ['nosite_0', 'nosite_1', 'nosite_2'],
      'Should probe beyond targetLimit*2 to find NO_WEBSITE leads'
    );
    assert.strictEqual(foundDiscovery.leads.length, 0); // mocked Lead.find returned []

    // 3. Mutual lock: active discovery blocks nicheSwarm with 409
    let releaseSlowPost;
    const slowPostStarted = new Promise(r => {
      axios.post = () => new Promise(resolve => {
        r();
        releaseSlowPost = () => resolve({ data: { places: [] } });
      });
    });
    const runningDisc = discoverLeads({
      category: 'salon',
      location: 'Pune',
      userId: 'mutual-lock-user',
    });
    await slowPostStarted;
    await assert.rejects(
      () => startNicheSwarm({ niches: ['salon'], location: 'Pune', userId: 'mutual-lock-user' }),
      (err) => err.statusCode === 409
    );
    releaseSlowPost();
    await runningDisc;

    // 4. NicheSwarm with 0 matches must NOT call Lead.deleteMany
    let swarmDeletes = 0;
    Lead.deleteMany = async () => { swarmDeletes++; return { deletedCount: 0 }; };
    axios.post = async () => ({
      data: {
        places: [{ id: 'has_site_only', displayName: { text: 'Has Site' }, websiteUri: 'https://example.com', userRatingCount: 100 }],
      },
    });
    await startNicheSwarm({
      niches: ['salon'],
      location: 'Pune',
      country: 'India',
      userId: 'swarm-zero-user',
      strictNoWebsite: true,
    });
    while (getNicheSwarmStatus('swarm-zero-user').running) {
      await new Promise(r => setTimeout(r, 15));
    }
    assert.strictEqual(swarmDeletes, 0, 'Swarm finding 0 matching leads must not wipe existing leads');
  } finally {
    axios.post = origPost;
    axios.get = origGet;
    if (origKey === undefined) delete process.env.GOOGLE_PLACES_API_KEY;
    else process.env.GOOGLE_PLACES_API_KEY = origKey;
    Lead.find = origLeadFind;
    Lead.deleteMany = origLeadDeleteMany;
    Lead.bulkWrite = origLeadBulkWrite;
    SeenPlace.find = origSeenFind;
    SeenPlace.bulkWrite = origSeenBulkWrite;
    dnsPromises.lookup = origDnsLookup;
  }
}

async function testWhatsappControllerAndService() {
  // sendSingle rejects > 2000 chars with 400
  {
    const res = makeRes();
    await whatsappController.sendSingle({
      user: { _id: new mongoose.Types.ObjectId() },
      body: {
        leadId: new mongoose.Types.ObjectId().toString(),
        message: 'a'.repeat(2001),
      },
    }, res, (e) => { throw e; });
    assert.strictEqual(res.statusCode, 400);
    assert.ok(res.body.error.includes('2000'));
  }

  // whatsapp.service.js: verifies onWhatsApp when supported, loggedOut deletes authDir, and disconnect race resets connecting
  const tmpUser = `wa_test_${Date.now()}`;
  const authDir = path.join(__dirname, '..', 'whatsapp-auth', tmpUser);
  const baileysPath = require.resolve('@whiskeysockets/baileys');
  const waServicePath = require.resolve('../src/services/whatsapp.service');
  const origBaileysCache = require.cache[baileysPath];
  const origWaServiceCache = require.cache[waServicePath];

  try {
    const EventEmitter = require('events');
    let lastMockSock = null;
    let delayFetchVersion = null;
    let onWhatsAppBehavior = async (jid) => [{ exists: true, jid }];

    const mockBaileys = {
      DisconnectReason: { loggedOut: 401 },
      useMultiFileAuthState: async () => ({ state: {}, saveCreds: () => {} }),
      fetchLatestBaileysVersion: async () => {
        if (delayFetchVersion) await delayFetchVersion;
        return { version: [2, 3000, 1] };
      },
      default: () => {
        const ev = new EventEmitter();
        lastMockSock = {
          ev,
          user: { id: '919876543210:1@s.whatsapp.net' },
          sent: [],
          async onWhatsApp(jid) {
            return onWhatsAppBehavior(jid);
          },
          async sendMessage(jid, content) {
            this.sent.push({ jid, content });
          },
          async logout() {},
          end() {},
        };
        return lastMockSock;
      },
    };

    require.cache[baileysPath] = { id: baileysPath, filename: baileysPath, loaded: true, exports: mockBaileys };
    delete require.cache[waServicePath];
    const waTest = require('../src/services/whatsapp.service');

    // 1. Start session, open connection, test onWhatsApp check, then loggedOut cleans authDir
    await waTest.startSession(tmpUser);
    assert.ok(fs.existsSync(authDir), 'authDir should exist during session');
    lastMockSock.ev.emit('connection.update', { connection: 'open' });
    assert.strictEqual(waTest.getStatus(tmpUser).connected, true);

    onWhatsAppBehavior = async () => [{ exists: false }];
    await assert.rejects(
      () => waTest.sendMessage(tmpUser, '9876543210', 'Hi'),
      /not registered on WhatsApp/i
    );

    onWhatsAppBehavior = async () => [{ exists: true, jid: '919876543210@s.whatsapp.net' }];
    const sendRes = await waTest.sendMessage(tmpUser, '9876543210', 'Hi there');
    assert.strictEqual(sendRes.sent, true);
    assert.strictEqual(lastMockSock.sent.length, 1);

    // Transient onWhatsApp error should fall back gracefully and still send
    onWhatsAppBehavior = async () => { throw new Error('temporary network blip'); };
    const fallbackSend = await waTest.sendMessage(tmpUser, '9876543210', 'Fallback msg');
    assert.strictEqual(fallbackSend.sent, true);
    assert.strictEqual(lastMockSock.sent.length, 2);

    // Emit loggedOut close -> authDir must be deleted
    lastMockSock.ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error: { output: { statusCode: 401 } } },
    });
    assert.strictEqual(waTest.getStatus(tmpUser).connected, false);
    assert.strictEqual(fs.existsSync(authDir), false, 'DisconnectReason.loggedOut must delete authDir from disk');

    // 2. Race: disconnect() while startSession is awaiting fetchLatestBaileysVersion resets connecting=false
    const raceUser = `${tmpUser}_race`;
    const raceAuthDir = path.join(__dirname, '..', 'whatsapp-auth', raceUser);
    let resolveVersion;
    delayFetchVersion = new Promise(r => { resolveVersion = r; });
    const startPromise = waTest.startSession(raceUser);
    await new Promise(r => setTimeout(r, 15));
    await waTest.disconnect(raceUser);
    resolveVersion();
    await startPromise;
    assert.strictEqual(waTest.getStatus(raceUser).connecting, false, 'disconnect() during startSession must keep connecting=false');
    fs.rmSync(raceAuthDir, { recursive: true, force: true });
  } finally {
    require.cache[baileysPath] = origBaileysCache;
    if (origWaServiceCache) require.cache[waServicePath] = origWaServiceCache;
    else delete require.cache[waServicePath];
    fs.rmSync(authDir, { recursive: true, force: true });
  }
}

async function runTests() {
  await testUserModelAndAuth();
  await testLeadDbAndControllers();
  await testWebsiteDetectAndSources();
  await testPlacesDiscoveryAndSwarmFixes();
  await testWhatsappControllerAndService();
  console.log('ALL AUTH GOOGLE AND FIXES TESTS PASSED');
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('TEST FAILED:', err);
    process.exit(1);
  });
