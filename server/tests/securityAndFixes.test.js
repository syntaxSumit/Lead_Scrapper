const assert = require('assert');
const axios = require('axios');
const mongoose = require('mongoose');

const { sanitizeHttpUrl, isPrivateIp, safeGet } = require('../src/utils/safeHttp');
const whatsappService = require('../src/services/whatsapp.service');
const outreachQueue = require('../src/services/outreachQueue.service');
const leadsController = require('../src/controllers/leads.controller');
const outreachController = require('../src/controllers/outreach.controller');
const whatsappController = require('../src/controllers/whatsapp.controller');
const Lead = require('../src/models/Lead');
const scoringService = require('../src/services/scoring.service');
const { buildVertexUrl } = require('../src/services/ai.service');

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  process.env.JWT_SECRET = 'test-secret-key-with-at-least-32-chars';
}
const { isOriginAllowed } = require('../src/index');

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

async function runTests() {
  // 1. safeHttp.js: sanitizeHttpUrl & isPrivateIp
  assert.strictEqual(sanitizeHttpUrl('javascript:alert(1)'), null);
  assert.strictEqual(sanitizeHttpUrl('data:text/html,<script>alert(1)</script>'), null);
  assert.strictEqual(sanitizeHttpUrl('https://user:pass@example.com/path'), null);
  assert.strictEqual(sanitizeHttpUrl('https://example.com/path?a=1'), 'https://example.com/path?a=1');
  assert.strictEqual(sanitizeHttpUrl('http://example.com'), 'http://example.com/');

  for (const ip of ['127.0.0.1', '169.254.169.254', '10.0.0.1', '100.64.0.1', '0.0.0.1', '::ffff:127.0.0.1', 'fe80::1']) {
    assert.strictEqual(isPrivateIp(ip), true, `Expected ${ip} to be private`);
  }
  assert.strictEqual(isPrivateIp('8.8.8.8'), false, 'Expected 8.8.8.8 to be public');

  // 2. safeHttp.js: safeGet blocks 302 redirect to metadata IP
  const origAxiosGet = axios.get;
  try {
    let calls = 0;
    axios.get = async () => {
      calls += 1;
      return {
        status: 302,
        headers: { location: 'http://169.254.169.254/latest/meta-data/' },
        data: '',
      };
    };
    await assert.rejects(
      () => safeGet('http://93.184.216.34/start'),
      (err) => err && /private|blocked|internal|redirect|unsafe|not allowed/i.test(err.message)
    );
    assert.strictEqual(calls, 1, 'Redirect target should be blocked before second axios.get call');
  } finally {
    axios.get = origAxiosGet;
  }

  // 3. whatsapp.service.js & outreachQueue.service.js user isolation
  const userA = new mongoose.Types.ObjectId().toString();
  const userB = new mongoose.Types.ObjectId().toString();
  const statusA = whatsappService.getStatus(userA);
  const statusB = whatsappService.getStatus(userB);
  assert.notStrictEqual(statusA, statusB);
  assert.strictEqual(statusA.connected, false);
  assert.strictEqual(statusB.connected, false);

  await assert.rejects(
    () => whatsappService.startSession('../evil'),
    (err) => err && /user/i.test(err.message)
  );

  const campA = outreachQueue.getCampaignStatus(userA);
  const campB = outreachQueue.getCampaignStatus(userB);
  assert.notStrictEqual(campA, campB);
  assert.strictEqual(campA.running, false);
  assert.strictEqual(campB.running, false);

  // Stop userB campaign should not affect anything or throw
  outreachQueue.stopCampaign(userB);
  assert.strictEqual(outreachQueue.getCampaignStatus(userA).running, false);

  // 4. leads.controller.js: query param normalization, limit/page clamping, ObjectId check
  const origFind = Lead.find;
  const origCountDocuments = Lead.countDocuments;
  let capturedLimit = null;
  let capturedSkip = null;
  try {
    Lead.find = () => ({
      sort() { return this; },
      skip(n) { capturedSkip = n; return this; },
      limit(n) { capturedLimit = n; return this; },
      lean() { return Promise.resolve([]); },
    });
    Lead.countDocuments = async () => 0;

    const req = {
      user: { _id: new mongoose.Types.ObjectId() },
      query: { search: ['evil', 'array'], limit: '500', page: '0' },
    };
    const res = makeRes();
    await leadsController.getLeads(req, res, (e) => { throw e; });
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(capturedLimit, 200, 'Expected limit clamped to 200');
    assert.strictEqual(capturedSkip, 0, 'Expected page clamped to 1 (skip 0)');
  } finally {
    Lead.find = origFind;
    Lead.countDocuments = origCountDocuments;
  }

  {
    const req = { user: { _id: new mongoose.Types.ObjectId() }, params: { id: 'not-an-object-id' } };
    const res = makeRes();
    await leadsController.getLead(req, res, (e) => { throw e; });
    assert.strictEqual(res.statusCode, 400);
  }

  // 5. outreach.controller.js: invalid ObjectId returns 400
  {
    const req = { user: { _id: new mongoose.Types.ObjectId() }, params: { id: 'bad-id' }, body: { language: 'klingon' } };
    const res = makeRes();
    await outreachController.generate(req, res, (e) => { throw e; });
    assert.strictEqual(res.statusCode, 400);
  }

  // 6. whatsapp.controller.js: sendSingle preserves existing lead.outreach fields
  const origFindOne = Lead.findOne;
  const origSendMessage = whatsappService.sendMessage;
  let savedCalled = false;
  try {
    const uid = new mongoose.Types.ObjectId();
    const lid = new mongoose.Types.ObjectId();
    const mockLead = {
      _id: lid,
      userId: uid,
      name: 'Test Biz',
      phone: '+919876543210',
      status: 'New',
      outreach: {
        emailSubject: 'Keep Subject',
        emailBody: 'Keep Body',
        callScript: 'Keep Script',
        language: 'hindi',
        toObject() {
          return {
            emailSubject: this.emailSubject,
            emailBody: this.emailBody,
            callScript: this.callScript,
            language: this.language,
          };
        },
      },
      async save() {
        savedCalled = true;
        return this;
      },
    };
    Lead.findOne = async () => mockLead;
    whatsappService.sendMessage = async () => ({ ok: true });

    const req = {
      user: { _id: uid },
      body: { leadId: lid.toString(), message: 'Hello WA' },
    };
    const res = makeRes();
    await whatsappController.sendSingle(req, res, (e) => { throw e; });
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(savedCalled, true, 'Expected lead.save() to be called');
    assert.strictEqual(mockLead.outreach.emailSubject, 'Keep Subject');
    assert.strictEqual(mockLead.outreach.emailBody, 'Keep Body');
    assert.strictEqual(mockLead.outreach.callScript, 'Keep Script');
    assert.strictEqual(mockLead.outreach.language, 'hindi');
    assert.strictEqual(mockLead.outreach.whatsapp, 'Hello WA');
  } finally {
    Lead.findOne = origFindOne;
    whatsappService.sendMessage = origSendMessage;
  }

  // 7. Lead.js schema preserves analysis.error and analysis.checks.fetchError
  {
    const doc = new Lead({
      userId: new mongoose.Types.ObjectId(),
      name: 'Schema Check Biz',
      analysis: {
        error: 'blocked',
        checks: { fetchError: true },
      },
    });
    assert.strictEqual(doc.analysis.error, 'blocked');
    assert.strictEqual(doc.analysis.checks.fetchError, true);
  }

  // 8. scoring.service.js: overallScore 'N/A' does not yield NaN leadScore
  {
    const result = scoringService.computeLeadScore({
      name: 'Score Biz',
      websiteStatus: 'HAS_WEBSITE',
      rating: 4.2,
      reviewCount: 50,
      phone: '+919876543210',
      analysis: { overallScore: 'N/A' },
    });
    assert.strictEqual(Number.isFinite(result.leadScore), true, `Expected finite leadScore, got ${result.leadScore}`);
  }

  // 9. index.js CORS: allow configured origins, https://*.vercel.app, and localhost only outside production
  {
    const prodOpts = { allowed: ['https://app.example.com'], nodeEnv: 'production' };
    assert.strictEqual(isOriginAllowed('https://app.example.com/', prodOpts), true);
    assert.strictEqual(isOriginAllowed('https://leadscout-git-main.vercel.app', prodOpts), true);
    assert.strictEqual(isOriginAllowed('http://leadscout.vercel.app', prodOpts), false);
    assert.strictEqual(isOriginAllowed('https://evil.vercel.app.attacker.com', prodOpts), false);
    assert.strictEqual(isOriginAllowed('http://localhost:5173', prodOpts), false);
    assert.strictEqual(isOriginAllowed('http://localhost:5173', { allowed: [], nodeEnv: 'development' }), true);
  }

  // 10. ai.service.js: Vertex AI endpoint uses global host or regional <loc>-aiplatform host
  {
    assert.strictEqual(
      buildVertexUrl('proj-1', 'global', 'gemini-3.5-flash'),
      'https://aiplatform.googleapis.com/v1/projects/proj-1/locations/global/publishers/google/models/gemini-3.5-flash:generateContent'
    );
    assert.strictEqual(
      buildVertexUrl('proj-1', 'us-central1', 'gemini-2.5-flash'),
      'https://us-central1-aiplatform.googleapis.com/v1/projects/proj-1/locations/us-central1/publishers/google/models/gemini-2.5-flash:generateContent'
    );
  }

  console.log('ALL SECURITY AND FIXES TESTS PASSED');
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
