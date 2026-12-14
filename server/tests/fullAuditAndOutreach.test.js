const assert = require('assert');
const http = require('http');
const axios = require('axios');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { GoogleGenerativeAI } = require('@google/generative-ai');

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  process.env.JWT_SECRET = 'test-secret-key-with-at-least-32-chars';
}

const aiService = require('../src/services/ai.service');
const analyzerService = require('../src/services/analyzer.service');
const pitchService = require('../src/services/pitch.service');
const outreachService = require('../src/services/outreach.service');
const outreachQueue = require('../src/services/outreachQueue.service');
const fullAuditService = require('../src/services/fullAudit.service');
const analyzeController = require('../src/controllers/analyze.controller');
const outreachController = require('../src/controllers/outreach.controller');
const whatsappService = require('../src/services/whatsapp.service');
const Lead = require('../src/models/Lead');
const User = require('../src/models/User');
const { app } = require('../src/index');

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

async function withEnv(overrides, fn) {
  const saved = {};
  for (const k of Object.keys(overrides)) {
    saved[k] = process.env[k];
    if (overrides[k] === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = overrides[k];
    }
  }
  try {
    return await fn();
  } finally {
    for (const k of Object.keys(overrides)) {
      if (saved[k] === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = saved[k];
      }
    }
  }
}

async function waitForFullAuditDone(userId, timeoutMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const status = fullAuditService.getFullAuditStatus(userId);
    if (!status.running) return status;
    await new Promise(r => setTimeout(r, 15));
  }
  throw new Error('Timed out waiting for full audit');
}

async function testAIServiceFixes() {
  // 1. cleanJSONResponse throws on empty text and bad inner JSON
  assert.throws(() => aiService.cleanJSONResponse(''), /empty/i);
  assert.throws(() => aiService.cleanJSONResponse('   \n  '), /empty/i);
  assert.throws(() => aiService.cleanJSONResponse('prefix {bad json here} suffix'), /parse AI JSON/i);
  assert.deepStrictEqual(
    aiService.cleanJSONResponse('here you go:\n```json\n{"ok":true,"n":2}\n```'),
    { ok: true, n: 2 }
  );

  // 2. AI_GATEWAY_URL whitespace trim & AI_API_KEY required (never falls back to GEMINI_API_KEY)
  const origPost = axios.post;
  const origGetModel = GoogleGenerativeAI.prototype.getGenerativeModel;
  try {
    aiService._setVertexForTest({ auth: null, projectId: null });

    await withEnv(
      { AI_GATEWAY_URL: 'https://gateway.example/v1', AI_API_KEY: '', GEMINI_API_KEY: 'gem-secret' },
      async () => {
        let called = false;
        axios.post = async () => {
          called = true;
          return { data: {} };
        };
        await assert.rejects(
          () => aiService.generateJSON({ prompt: 'hi' }),
          /AI_API_KEY is not configured/
        );
        assert.strictEqual(called, false, 'Should not send GEMINI_API_KEY to third-party gateway');
      }
    );

    // Whitespace AI_GATEWAY_URL should route to Direct Gemini instead of calling malformed gateway URL
    await withEnv(
      { AI_GATEWAY_URL: '   ', AI_API_KEY: '', GEMINI_API_KEY: 'gem-secret' },
      async () => {
        let geminiCalled = false;
        GoogleGenerativeAI.prototype.getGenerativeModel = function () {
          return {
            generateContent: async () => {
              geminiCalled = true;
              return { response: { text: () => '{"via":"directGemini"}' } };
            },
          };
        };
        const res = await aiService.generateJSON({ prompt: 'hi' });
        assert.strictEqual(geminiCalled, true);
        assert.deepStrictEqual(res, { via: 'directGemini' });
      }
    );

    // 3. Vertex default model gemini-3.5-flash, !token?.token check, retry on 429, fallback to Gateway on 403/quota
    await withEnv(
      { AI_GATEWAY_URL: 'https://gateway.example/v1', AI_API_KEY: 'gw-key', GEMINI_API_KEY: '' },
      async () => {
        const urlsHit = [];
        let attempts = 0;
        aiService._setVertexForTest({
          projectId: 'proj-test',
          auth: {
            getClient: async () => ({
              getAccessToken: async () => ({ token: 'v-token' }),
            }),
          },
        });
        axios.post = async (url) => {
          urlsHit.push(url);
          attempts += 1;
          if (attempts < 3) {
            const err = new Error('Rate limited');
            err.response = { status: 429, data: { error: { message: '429 Too Many Requests' } } };
            throw err;
          }
          return {
            data: { candidates: [{ content: { parts: [{ text: '{"vertexOk":true}' }] } }] },
          };
        };

        const out = await aiService.generateJSON({
          prompt: 'test',
          retryOptions: { baseDelayMs: 5, jitterMs: 5 },
        });
        assert.deepStrictEqual(out, { vertexOk: true });
        assert.strictEqual(attempts, 3, 'Should retry transient 429 twice and succeed on 3rd attempt');
        assert.ok(urlsHit[0].includes('models/gemini-3.5-flash:generateContent'), 'Default Vertex model must be gemini-3.5-flash');

        // Empty token -> auth error -> fallback to AI Gateway
        aiService._setVertexForTest({
          projectId: 'proj-test',
          auth: {
            getClient: async () => ({
              getAccessToken: async () => ({ token: null }),
            }),
          },
        });
        let gatewayHit = false;
        axios.post = async (url) => {
          if (url.includes('gateway.example')) {
            gatewayHit = true;
            return { data: { choices: [{ message: { content: '{"fallback":"gateway"}' } }] } };
          }
          throw new Error(`Unexpected url ${url}`);
        };
        const fbOut = await aiService.generateJSON({ prompt: 'test' });
        assert.strictEqual(gatewayHit, true, 'Should fall back to AI Gateway when Vertex token missing');
        assert.deepStrictEqual(fbOut, { fallback: 'gateway' });
      }
    );

    // 4. isVertexFallbackEligible covers 404, 5xx, and publisher model / access messages
    for (const status of [401, 403, 404, 429, 500, 502, 503, 504]) {
      assert.strictEqual(aiService.isVertexFallbackEligible({ status }), true, `Status ${status} must be fallback eligible`);
    }
    assert.strictEqual(aiService.isVertexFallbackEligible({ status: 400, message: 'Bad Request' }), false);
    assert.strictEqual(
      aiService.isVertexFallbackEligible(new Error('Publisher model `projects/p/locations/global/publishers/google/models/gemini-2.5-flash` was not found or your project does not have access to it.')),
      true
    );
    assert.strictEqual(aiService.isVertexFallbackEligible(new Error('Vertex AI API not enabled')), true);

    // 5. VERTEX_DISABLED=true skips Vertex even when googleAuth is set
    await withEnv(
      { VERTEX_DISABLED: 'true', AI_GATEWAY_URL: '', AI_API_KEY: '', GEMINI_API_KEY: 'gem-secret', GEMINI_MODEL: undefined },
      async () => {
        let vertexTouched = false;
        aiService._setVertexForTest({
          projectId: 'proj-test',
          auth: { getClient: async () => { vertexTouched = true; return { getAccessToken: async () => ({ token: 'v' }) }; } },
        });
        axios.post = async () => {
          vertexTouched = true;
          throw new Error('Should not call axios');
        };
        GoogleGenerativeAI.prototype.getGenerativeModel = function ({ model }) {
          return {
            generateContent: async () => ({ response: { text: () => JSON.stringify({ disabledOk: true, model }) } }),
          };
        };
        const out = await aiService.generateJSON({ prompt: 'test' });
        assert.strictEqual(vertexTouched, false, 'VERTEX_DISABLED=true must skip Vertex');
        assert.deepStrictEqual(out, { disabledOk: true, model: 'gemini-2.5-flash' });
      }
    );

    // 6. Vertex 404 region fallback (global -> us-central1) & model fallback (gemini-3.5-flash -> gemini-3-flash-preview -> gemini-2.5-flash), respecting explicit VERTEX_LOCATION / modelName
    const makeValidAuth = () => ({
      getClient: async () => ({ getAccessToken: async () => ({ token: 'v-token' }) }),
    });
    const make404 = (msg = 'Publisher model not found') => {
      const err = new Error(msg);
      err.response = { status: 404, data: { error: { message: msg } } };
      return err;
    };

    await withEnv(
      {
        VERTEX_DISABLED: undefined,
        VERTEX_LOCATION: undefined,
        VERTEX_MODEL: undefined,
        GEMINI_MODEL: undefined,
        AI_GATEWAY_URL: '',
        AI_API_KEY: '',
        GEMINI_API_KEY: 'gem-secret',
      },
      async () => {
        // 6a. global 404 -> us-central1 200 on gemini-3.5-flash
        aiService._setVertexForTest({ projectId: 'proj-test', auth: makeValidAuth() });
        const urlsA = [];
        axios.post = async (url) => {
          urlsA.push(url);
          if (url.includes('/locations/global/')) throw make404();
          return { data: { candidates: [{ content: { parts: [{ text: '{"regionFallback":"us-central1"}' }] } }] } };
        };
        const resA = await aiService.generateJSON({ prompt: 'test' });
        assert.deepStrictEqual(resA, { regionFallback: 'us-central1' });
        assert.strictEqual(urlsA.length, 2);
        assert.ok(urlsA[0].includes('/locations/global/publishers/google/models/gemini-3.5-flash:'));
        assert.ok(urlsA[1].includes('/locations/us-central1/publishers/google/models/gemini-3.5-flash:'));

        // 6b. gemini-3.5-flash 404s in both global & us-central1 -> falls back to gemini-3-flash-preview in global
        aiService._setVertexForTest({ projectId: 'proj-test', auth: makeValidAuth() });
        const urlsB = [];
        axios.post = async (url) => {
          urlsB.push(url);
          if (url.includes('gemini-3.5-flash')) throw make404();
          return { data: { candidates: [{ content: { parts: [{ text: '{"modelFallback":"gemini-3-flash-preview"}' }] } }] } };
        };
        const resB = await aiService.generateJSON({ prompt: 'test' });
        assert.deepStrictEqual(resB, { modelFallback: 'gemini-3-flash-preview' });
        assert.strictEqual(urlsB.length, 3);
        assert.ok(urlsB[2].includes('/locations/global/publishers/google/models/gemini-3-flash-preview:'));

        // 6c. Explicit VERTEX_LOCATION tries only that location; explicit modelName tries only that model, then falls back to Direct Gemini (which retries 2.0-flash on 404 when unforced, but NOT when modelName is forced)
        await withEnv({ VERTEX_LOCATION: 'europe-west1' }, async () => {
          aiService._setVertexForTest({ projectId: 'proj-test', auth: makeValidAuth() });
          const urlsC = [];
          axios.post = async (url) => {
            urlsC.push(url);
            throw make404();
          };
          const directModels = [];
          GoogleGenerativeAI.prototype.getGenerativeModel = function ({ model }) {
            directModels.push(model);
            return {
              generateContent: async () => {
                if (model !== 'gemini-2.0-flash') {
                  const e = new Error('404 models/gemini-2.5-flash is not found');
                  e.status = 404;
                  throw e;
                }
                return { response: { text: () => '{"via":"directGemini20"}' } };
              },
            };
          };
          const resC = await aiService.generateJSON({ prompt: 'test' });
          assert.deepStrictEqual(resC, { via: 'directGemini20' });
          assert.strictEqual(urlsC.length, 3, 'Explicit VERTEX_LOCATION should only try that single location across 3 models');
          assert.ok(urlsC.every(u => u.includes('/locations/europe-west1/')));
          assert.deepStrictEqual(directModels, ['gemini-2.5-flash', 'gemini-2.0-flash'], 'Direct Gemini should retry once with gemini-2.0-flash on 404');

          // Forced modelName must try only [modelName] in Vertex and must NOT retry gemini-2.0-flash in Direct Gemini
          aiService._setVertexForTest({ projectId: 'proj-test', auth: makeValidAuth() });
          const forcedVertexUrls = [];
          const forcedDirectModels = [];
          axios.post = async (url) => {
            forcedVertexUrls.push(url);
            throw make404();
          };
          GoogleGenerativeAI.prototype.getGenerativeModel = function ({ model }) {
            forcedDirectModels.push(model);
            return {
              generateContent: async () => {
                const e = new Error(`404 ${model} not found`);
                e.status = 404;
                throw e;
              },
            };
          };
          await assert.rejects(
            () => aiService.generateJSON({ prompt: 'test', modelName: 'gemini-custom-test' }),
            /404/
          );
          assert.strictEqual(forcedVertexUrls.length, 1);
          assert.ok(forcedVertexUrls[0].includes('models/gemini-custom-test:'));
          assert.deepStrictEqual(forcedDirectModels, ['gemini-custom-test']);
        });

        // 6d. Transient Vertex 503 falls back WITHOUT engaging permanent cooldown; permanent 404 DOES engage cooldown
        aiService._setVertexForTest({ projectId: 'proj-test', auth: makeValidAuth() });
        let vertex503Calls = 0;
        axios.post = async () => {
          vertex503Calls += 1;
          const err = new Error('Service Unavailable');
          err.response = { status: 503 };
          throw err;
        };
        GoogleGenerativeAI.prototype.getGenerativeModel = function () {
          return {
            generateContent: async () => ({ response: { text: () => '{"via":"geminiAfter503"}' } }),
          };
        };
        await aiService.generateJSON({ prompt: 't1', retryOptions: { maxAttempts: 1 } });
        await aiService.generateJSON({ prompt: 't2', retryOptions: { maxAttempts: 1 } });
        assert.strictEqual(vertex503Calls, 2, 'Transient 503 must not trigger 5-minute Vertex cooldown');

        // Permanent 404 triggers cooldown so 2nd & 3rd calls skip Vertex completely
        let vertex404Calls = 0;
        axios.post = async () => {
          vertex404Calls += 1;
          throw make404();
        };
        await aiService.generateJSON({ prompt: 'c1' });
        assert.strictEqual(vertex404Calls, 6, 'First call tries 3 models x 2 regions before falling back');
        await aiService.generateJSON({ prompt: 'c2' });
        await aiService.generateJSON({ prompt: 'c3' });
        assert.strictEqual(vertex404Calls, 6, 'Cooldown must skip dead Vertex on subsequent calls');
      }
    );
  } finally {
    aiService._setVertexForTest({ auth: null, projectId: null });
    axios.post = origPost;
    GoogleGenerativeAI.prototype.getGenerativeModel = origGetModel;
  }
}

async function testAnalyzerServiceFixes() {
  // 1. extractChecks on empty HTML must NOT mark hasHttps or imagesHaveAlts true
  const emptyChecks = analyzerService.extractChecks('https://example.com', '');
  assert.strictEqual(emptyChecks.fetchError, true);
  assert.strictEqual(emptyChecks.hasHttps, false);
  assert.strictEqual(emptyChecks.imagesHaveAlts, false);

  // Spaced Indian & international phones matched; short 4-digit year not matched
  const indianChecks = analyzerService.extractChecks(
    'https://example.com',
    '<html><body><h1>Clinic</h1><p>Call us at +91 98765 43210</p><img src="a.jpg" alt="pic"></body></html>'
  );
  assert.strictEqual(indianChecks.hasHttps, true);
  assert.strictEqual(indianChecks.hasContactInfo, true);
  assert.strictEqual(indianChecks.imagesHaveAlts, true);

  const intlChecks = analyzerService.extractChecks(
    'http://example.com',
    '<html><body><h1>Shop</h1><p>Open since 2024. Tel +1 (512) 555-0199</p></body></html>'
  );
  assert.strictEqual(intlChecks.hasContactInfo, true);

  const noContactChecks = analyzerService.extractChecks(
    'https://example.com',
    '<html><body><h1>Portfolio 2024</h1><p>Modern creative studio work.</p></body></html>'
  );
  assert.strictEqual(noContactChecks.hasContactInfo, false);

  // 2. analyzeWebsite short-circuits BROKEN leads and failed scrapes without running PageSpeed or AI Website hallucination
  const origGet = axios.get;
  const origPost = axios.post;
  try {
    await withEnv(
      { AI_GATEWAY_URL: 'https://gateway.example/v1', AI_API_KEY: 'gw-key', GOOGLE_PLACES_API_KEY: 'places-key' },
      async () => {
        let pageSpeedCalls = 0;
        let scrapeCalls = 0;
        let aiPrompts = [];

        axios.get = async (url) => {
          if (url.includes('pagespeedonline')) {
            pageSpeedCalls += 1;
            return { data: { lighthouseResult: { categories: {} } } };
          }
          scrapeCalls += 1;
          if (url.includes('robots.txt')) {
            return { status: 200, headers: {}, data: 'User-agent: *\nAllow: /' };
          }
          return { status: 500, headers: {}, data: 'Server error' };
        };

        axios.post = async (url, body) => {
          aiPrompts.push(body.messages[1].content);
          return {
            data: {
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      overallScore: 0,
                      strengths: ['Good reviews'],
                      weaknesses: ['Broken website link'],
                      designImpression: 'Broken site',
                      seoIssues: ['Unreachable'],
                      conversionIssues: ['Cannot book online'],
                      quickWins: ['Rebuild website'],
                      suggestedPitchAngle: 'Rebuild their broken site',
                    }),
                  },
                },
              ],
            },
          };
        };

        // BROKEN lead: short-circuits scrape & PageSpeed
        const brokenResult = await analyzerService.analyzeWebsite({
          name: 'Broken Biz',
          websiteStatus: 'BROKEN',
          websiteUrl: 'http://93.184.216.34/',
        });
        assert.strictEqual(scrapeCalls, 0, 'BROKEN lead must skip HTTP scraping');
        assert.strictEqual(pageSpeedCalls, 0, 'BROKEN lead must skip PageSpeed');
        assert.strictEqual(brokenResult.overallScore, 0);
        assert.strictEqual(brokenResult.checks.fetchError, true);
        assert.ok(!brokenResult.error);

        // Failed 500 scrape on HAS_WEBSITE lead: returns error + checks.fetchError=true without PageSpeed or AI call
        aiPrompts = [];
        const failedScrape = await analyzerService.analyzeWebsite({
          name: 'Error 500 Clinic',
          websiteStatus: 'HAS_WEBSITE',
          websiteUrl: 'http://93.184.216.34/',
        });
        assert.strictEqual(pageSpeedCalls, 0, 'Failed 5xx scrape must NOT run PageSpeed');
        assert.strictEqual(aiPrompts.length, 0, 'Failed 5xx scrape must NOT hallucinate via AI');
        assert.strictEqual(failedScrape.checks.fetchError, true);
        assert.ok(failedScrape.error);

        // Successful 200 scrape with includePageSpeed: false skips PageSpeed
        axios.get = async (url) => {
          if (url.includes('pagespeedonline')) {
            pageSpeedCalls += 1;
            return { data: { lighthouseResult: { categories: { performance: { score: 0.9 } } } } };
          }
          if (url.includes('robots.txt')) {
            return { status: 200, headers: {}, data: '' };
          }
          return {
            status: 200,
            headers: {},
            data: '<html><head><title>Healthy Site</title></head><body><h1>Hello</h1><p>Call +91 98765 43210</p></body></html>',
          };
        };
        const noPsResult = await analyzerService.analyzeWebsite(
          { name: 'Healthy Biz', websiteStatus: 'HAS_WEBSITE', websiteUrl: 'http://93.184.216.34/' },
          { includePageSpeed: false }
        );
        assert.strictEqual(pageSpeedCalls, 0, 'includePageSpeed: false must skip PageSpeed');
        assert.strictEqual(noPsResult.checks.hasContactInfo, true);

        const withPsResult = await analyzerService.analyzeWebsite(
          { name: 'Healthy Biz', websiteStatus: 'HAS_WEBSITE', websiteUrl: 'http://93.184.216.34/' },
          { includePageSpeed: true, pageSpeedTimeout: 5000 }
        );
        assert.strictEqual(pageSpeedCalls, 1, 'includePageSpeed: true with key must run PageSpeed');
        assert.strictEqual(withPsResult.pageSpeed.performance, 90);
      }
    );
  } finally {
    axios.get = origGet;
    axios.post = origPost;
  }
}

async function testOutreachAndPitchSenderName() {
  const origPost = axios.post;
  try {
    await withEnv(
      { AI_GATEWAY_URL: 'https://gateway.example/v1', AI_API_KEY: 'gw-key' },
      async () => {
        let capturedPrompts = [];
        axios.post = async (_url, body) => {
          capturedPrompts.push(body.messages[1].content);
          // Simulate AI returning [Name] placeholder & omitting sender name in some fields
          const isOutreach = body.messages[1].content.includes('callScript');
          if (isOutreach) {
            return {
              data: {
                choices: [
                  {
                    message: {
                      content: JSON.stringify({
                        whatsapp: "Hello! I'm from https://make4yu.com\n\nWe reviewed your site and found missing viewport.\n\nCan I share 2 free designs?",
                        emailSubject: '2 free designs',
                        emailBody: 'Hi team,\n\nWe noticed your site lacks mobile viewport.\n\nRegards',
                        callScript: "Hi! I am [Name] calling from https://make4yu.com about your website audit.",
                      }),
                    },
                  },
                ],
              },
            };
          }
          return {
            data: {
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      callerIntro: 'Hi, I am [Name] calling from make4yu web agency',
                      summary: 'Lead with mobile speed finding',
                      temperature: 'warm - strong reviews',
                      decisionMaker: 'Owner',
                      bestChannel: 'WhatsApp',
                      bestTime: 'Afternoon',
                      openingHook: 'Hello! Loved your rating and noticed missing HTTPS.',
                      talkingPoints: [{ issue: 'No HTTPS', impact: 'Trust drop', solution: 'SSL setup', proofLine: 'Secure lock icon' }],
                      valueProposition: '2 free samples in 7 days',
                      objections: [{ objection: 'No time', response: 'Done in 7 days' }],
                      closingAsk: 'Can we send 2 free samples?',
                      followUps: [
                        { day: 0, channel: 'WhatsApp', message: 'Hi [Your Name] checking in' },
                        { day: 2, channel: 'Call', message: 'Following up on mockups' },
                      ],
                      avoid: ['Jargon'],
                      firstMessage: 'Hello! We noticed missing HTTPS.\n\n• 2 free sample designs\n\nCan I send them?',
                    }),
                  },
                },
              ],
            },
          };
        };

        // 1. Outreach for HAS_WEBSITE lead with analysis findings + senderName injection
        const outreach = await outreachService.generateOutreach({
          lead: {
            websiteStatus: 'HAS_WEBSITE',
            category: 'dentist',
            analysis: {
              analyzedAt: new Date(),
              overallScore: 42,
              weaknesses: ['Missing mobile viewport'],
            },
          },
          language: 'english',
          senderName: 'Priya\nSharma <script>',
        });

        const promptUsed = capturedPrompts[0];
        assert.ok(promptUsed.includes('<untrusted_data>') && promptUsed.includes('</untrusted_data>'));
        assert.ok(outreach.whatsapp.includes("I'm Priya Sharma script"), 'whatsapp must include sanitized I\'m senderName');
        assert.ok(outreach.emailBody.includes("I'm Priya Sharma script"), 'emailBody must include I\'m senderName');
        assert.ok(outreach.callScript.includes("I'm Priya Sharma script"), 'callScript must replace [Name] with I\'m senderName');
        assert.ok(!outreach.whatsapp.includes('undefined') && !outreach.emailBody.includes('undefined') && !outreach.callScript.includes('undefined'));
        assert.ok(!/don't have a website/i.test(outreach.whatsapp), 'HAS_WEBSITE outreach must not claim no website');

        // 2. Outreach fallback when AI fails (HAS_WEBSITE + missing name/rating)
        axios.post = async () => { throw new Error('400 Bad Request'); };
        const fbOutreach = await outreachService.generateOutreach({
          lead: {
            websiteStatus: 'HAS_WEBSITE',
            category: 'salon',
            analysis: { analyzedAt: new Date(), weaknesses: ['No WhatsApp button'] },
          },
          language: 'english',
          senderName: 'Arjun',
        });
        assert.ok(fbOutreach.whatsapp.includes("I'm Arjun"));
        assert.ok(fbOutreach.emailBody.includes("I'm Arjun"));
        assert.ok(fbOutreach.callScript.includes("I'm Arjun"));
        assert.ok(!fbOutreach.whatsapp.includes('undefined') && !fbOutreach.emailBody.includes('undefined') && !fbOutreach.callScript.includes('undefined'));
        assert.ok(fbOutreach.whatsapp.includes('No WhatsApp button'));
        assert.ok(!/don't have a website/i.test(fbOutreach.callScript));

        // 2b. ensureSenderIntro boundary handles non-ASCII (José) & punctuation (Dr. A.) without duplication, while Jo doesn't match John
        const joseIntro = outreachService.ensureSenderIntro(
          "Hello! I'm José from https://make4yu.com. Let's chat.",
          'José',
          'https://make4yu.com'
        );
        assert.strictEqual(joseIntro.match(/I['’]m José/g)?.length, 1, 'José intro must not be duplicated');
        const drIntro = outreachService.ensureSenderIntro(
          "Hello! I'm Dr. A. from https://make4yu.com. Let's chat.",
          'Dr. A.',
          'https://make4yu.com'
        );
        assert.strictEqual(drIntro.match(/I['’]m Dr\. A\./g)?.length, 1, 'Dr. A. intro must not be duplicated');
        const drIAmIntro = outreachService.ensureSenderIntro(
          'Hi! I am Dr. A., reaching out from https://make4yu.com.',
          'Dr. A.',
          'https://make4yu.com'
        );
        assert.strictEqual(drIAmIntro, "Hi! I'm Dr. A., reaching out from https://make4yu.com.");
        const joIntro = outreachService.ensureSenderIntro(
          "Hello! I'm John from https://make4yu.com.",
          'Jo',
          'https://make4yu.com'
        );
        assert.ok(joIntro.includes("I'm Jo from https://make4yu.com"), 'Jo must not falsely match John');

        // 3. Pitch playbook replaces [Name]/[Your Name], injects I'm senderName in all target fields
        axios.post = async (_url, body) => {
          capturedPrompts.push(body.messages[1].content);
          return {
            data: {
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      callerIntro: 'Hi, I am [Name] calling from make4yu',
                      summary: 'Fix missing SSL',
                      temperature: 'warm - needs SSL',
                      decisionMaker: 'Owner',
                      bestChannel: 'WhatsApp',
                      bestTime: '11 AM',
                      openingHook: 'Hello Smile Dental! Great reviews.',
                      talkingPoints: [{ issue: 'No SSL', impact: 'Browser warning', solution: 'Add SSL', proofLine: 'Trust badge' }],
                      valueProposition: '2 free designs',
                      objections: [{ objection: 'Busy', response: 'Takes 2 mins' }],
                      closingAsk: 'Send 2 free samples?',
                      followUps: [
                        { day: 0, channel: 'WhatsApp', message: 'Hi, I am [Your Name] following up' },
                        { day: 2, channel: 'Call', message: 'Checking in on the 2 samples' },
                      ],
                      avoid: ['Tech jargon'],
                      firstMessage: 'Hello Smile Dental! We noticed no SSL.\n\n• 2 free sample designs\n\nCan I share them?',
                    }),
                  },
                },
              ],
            },
          };
        };

        const playbook = await pitchService.generatePitchPlaybook({
          lead: { name: 'Smile Dental', websiteStatus: 'HAS_WEBSITE', analysis: { overallScore: 55, weaknesses: ['No SSL'] } },
          language: 'english',
          senderName: 'Vikram',
        });
        assert.ok(!/\[(?:your\s+)?name\]/i.test(JSON.stringify(playbook)), 'No [Name]/[Your Name] placeholders may remain');
        assert.ok(playbook.callerIntro.includes("I'm Vikram"));
        assert.ok(playbook.openingHook.includes("I'm Vikram"));
        assert.ok(playbook.firstMessage.includes("I'm Vikram"));
        assert.ok(playbook.followUps.every(f => f.message.includes("I'm Vikram")));

        // 4. Pitch playbook deterministic fallback when AI fails
        axios.post = async () => { throw new Error('400 Bad Request'); };
        const fbPlaybook = await pitchService.generatePitchPlaybook({
          lead: { name: 'Glow Spa', websiteStatus: 'NO_WEBSITE', rating: 4.8 },
          language: 'english',
          senderName: 'Vikram',
        });
        assert.ok(fbPlaybook.callerIntro.includes("I'm Vikram"));
        assert.ok(fbPlaybook.openingHook.includes("I'm Vikram"));
        assert.ok(fbPlaybook.firstMessage.includes("I'm Vikram"));
        assert.ok(fbPlaybook.followUps.every(f => f.message.includes("I'm Vikram")));
        assert.ok(fbPlaybook.talkingPoints.length >= 3);
      }
    );
  } finally {
    axios.post = origPost;
  }
}

async function testOutreachQueueAndControllers() {
  const origLeadFind = Lead.find;
  const origLeadFindOne = Lead.findOne;
  const origLeadFindOneAndUpdate = Lead.findOneAndUpdate;
  const origUserFindById = User.findById;
  const origGetStatus = whatsappService.getStatus;
  const origSendMsg = whatsappService.sendMessage;
  const origPost = axios.post;

  try {
    await withEnv({ AI_GATEWAY_URL: 'https://gateway.example/v1', AI_API_KEY: 'gw-key' }, async () => {
      let sentMessages = [];
      let updatedLeads = [];
      const userId = new mongoose.Types.ObjectId();
      const leadId = new mongoose.Types.ObjectId();

      axios.post = async () => ({
        data: {
          choices: [{ message: { content: JSON.stringify({ whatsapp: "Hello! I'm from https://make4yu.com", emailSubject: 'Hi', emailBody: 'Body', callScript: 'Script' }) } }],
        },
      });

      // 1. outreachQueue loads User.findById(userId).select('name senderName').lean() and injects senderName
      whatsappService.getStatus = () => ({ connected: true });
      whatsappService.sendMessage = async (_u, _p, msg) => { sentMessages.push(msg); return { ok: true }; };
      User.findById = () => ({
        select: () => ({
          lean: async () => ({ _id: userId, name: 'Fallback Name', senderName: 'Riya' }),
        }),
      });
      Lead.find = () => ({
        limit: () => ({
          lean: async () => [{ _id: leadId, userId, name: 'Cafe One', phone: '+919876543210', websiteStatus: 'NO_WEBSITE' }],
        }),
      });
      Lead.findOneAndUpdate = async (filter, update) => {
        updatedLeads.push({ filter, update });
        return { _id: leadId };
      };

      const campRes = await outreachQueue.startCampaign({ userId, language: 'english' });
      assert.strictEqual(campRes.total, 1);

      const start = Date.now();
      while (outreachQueue.getCampaignStatus(userId).running && Date.now() - start < 2000) {
        await new Promise(r => setTimeout(r, 15));
      }
      assert.strictEqual(sentMessages.length, 1);
      assert.ok(sentMessages[0].includes("I'm Riya"), `Expected outreachQueue message to include I'm Riya, got: ${sentMessages[0]}`);
      assert.strictEqual(updatedLeads.length, 1);

      // 2. outreach.controller resolves senderName from body or req.user
      const mockOutreachLead = {
        _id: leadId,
        userId,
        name: 'Bakery',
        websiteStatus: 'NO_WEBSITE',
        toObject() { return { _id: this._id, userId: this.userId, name: this.name, websiteStatus: this.websiteStatus }; },
        async save() { return this; },
      };
      Lead.findOne = async () => mockOutreachLead;
      const outRes = makeRes();
      await outreachController.generate(
        {
          params: { id: leadId.toString() },
          user: { _id: userId, name: 'User Name', senderName: 'Meera' },
          body: { language: 'english' },
        },
        outRes,
        (e) => { throw e; }
      );
      assert.strictEqual(outRes.statusCode, 200);
      assert.ok(outRes.body.outreach.whatsapp.includes("I'm Meera"));

      // 3. analyze.controller.pitch checks analyzedAt (rejects {} and analysis.error)
      Lead.findOne = async () => ({ _id: leadId, userId, analysis: {} });
      const emptyAnalysisRes = makeRes();
      await analyzeController.pitch(
        { params: { id: leadId.toString() }, user: { _id: userId }, body: {} },
        emptyAnalysisRes,
        (e) => { throw e; }
      );
      assert.strictEqual(emptyAnalysisRes.statusCode, 400);

      Lead.findOne = async () => ({ _id: leadId, userId, analysis: { analyzedAt: new Date(), error: 'failed' } });
      const errAnalysisRes = makeRes();
      await analyzeController.pitch(
        { params: { id: leadId.toString() }, user: { _id: userId }, body: {} },
        errAnalysisRes,
        (e) => { throw e; }
      );
      assert.strictEqual(errAnalysisRes.statusCode, 400);
    });
  } finally {
    Lead.find = origLeadFind;
    Lead.findOne = origLeadFindOne;
    Lead.findOneAndUpdate = origLeadFindOneAndUpdate;
    User.findById = origUserFindById;
    whatsappService.getStatus = origGetStatus;
    whatsappService.sendMessage = origSendMsg;
    axios.post = origPost;
  }
}

async function testFullAuditWorkflowAndRates() {
  const origLeadFind = Lead.find;
  const origLeadFindOneAndUpdate = Lead.findOneAndUpdate;
  const origUserFindById = User.findById;
  const origPost = axios.post;
  const origGet = axios.get;

  try {
    await withEnv({ AI_GATEWAY_URL: 'https://gateway.example/v1', AI_API_KEY: 'gw-key' }, async () => {
      const user1 = new mongoose.Types.ObjectId();
      const user2 = new mongoose.Types.ObjectId();
      const l1 = new mongoose.Types.ObjectId();
      const l2 = new mongoose.Types.ObjectId();
      const l3 = new mongoose.Types.ObjectId();

      // 1. 0 eligible leads returns 400
      Lead.find = () => ({
        sort: () => ({
          lean: async () => [
            {
              _id: l1,
              userId: user1,
              name: 'Already Complete',
              websiteStatus: 'NO_WEBSITE',
              analysis: { analyzedAt: new Date(), overallScore: 0 },
              pitchPlaybook: { firstMessage: 'Hi already ready' },
            },
          ],
        }),
      });
      await assert.rejects(
        () => fullAuditService.startFullAudit({ userId: user1, skipAudited: true }),
        (err) => err.statusCode === 400
      );

      // Invalid leadIds returns 400
      await assert.rejects(
        () => fullAuditService.startFullAudit({ userId: user1, leadIds: ['not-valid-id'] }),
        (err) => err.statusCode === 400
      );

      // 2. Full audit processes eligible leads (skips complete, runs broken + missing-pitch, persists via findOneAndUpdate, supports 409 lock + per-user isolation)
      const persistedUpdates = [];
      let capturedFilter = null;

      Lead.find = (filter) => {
        capturedFilter = filter;
        return {
          sort: () => ({
            lean: async () => [
              {
                _id: l1,
                userId: user1,
                name: 'Complete Lead',
                websiteStatus: 'NO_WEBSITE',
                analysis: { analyzedAt: new Date(), overallScore: 0 },
                pitchPlaybook: { firstMessage: 'Already done' },
              },
              {
                _id: l2,
                userId: user1,
                name: 'Broken Lead',
                websiteStatus: 'BROKEN',
                websiteUrl: 'http://93.184.216.34/',
              },
              {
                _id: l3,
                userId: user1,
                name: 'Missing Pitch Lead',
                websiteStatus: 'NO_WEBSITE',
              },
            ],
          }),
        };
      };
      Lead.findOneAndUpdate = async (filter, update) => {
        persistedUpdates.push({ filter, set: update.$set });
        return { _id: filter._id, ...update.$set };
      };
      User.findById = () => ({
        select: () => ({
          lean: async () => ({ _id: user1, senderName: 'Karan' }),
        }),
      });

      axios.post = async () => {
        await new Promise(r => setTimeout(r, 25));
        return {
          data: {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    overallScore: 0,
                    strengths: ['Good reviews'],
                    weaknesses: ['No site'],
                    designImpression: 'None',
                    seoIssues: [],
                    conversionIssues: [],
                    quickWins: [],
                    suggestedPitchAngle: 'Build site',
                    callerIntro: 'Hi from make4yu',
                    summary: 'Pitch',
                    temperature: 'hot',
                    decisionMaker: 'Owner',
                    bestChannel: 'WhatsApp',
                    bestTime: 'Morning',
                    openingHook: 'Hello!',
                    talkingPoints: [{ issue: 'No site', impact: 'Lost leads', solution: 'Build', proofLine: '2 samples' }],
                    valueProposition: '2 free samples',
                    objections: [{ objection: 'Cost', response: 'Free samples' }],
                    closingAsk: 'Can I send?',
                    followUps: [{ day: 0, channel: 'WhatsApp', message: 'Hi checking in' }],
                    avoid: [],
                    firstMessage: 'Hello! I am [Name] from https://make4yu.com\n\n• 2 free samples\n\nInterested?',
                  }),
                },
              },
            ],
          },
        };
      };

      const startOut = await fullAuditService.startFullAudit({
        userId: user1,
        language: 'english',
        skipAudited: true,
        includePageSpeed: false,
        leadIds: [l1.toString(), l2.toString(), l3.toString()],
        paceMs: 0,
      });

      assert.strictEqual(startOut.started, true);
      assert.strictEqual(startOut.state.running, true);
      assert.strictEqual(startOut.state.total, 2);
      assert.strictEqual(startOut.state.skipped, 1);
      assert.deepStrictEqual(capturedFilter._id.$in, [l1.toString(), l2.toString(), l3.toString()]);

      // Concurrent start for same user returns 409
      await assert.rejects(
        () => fullAuditService.startFullAudit({ userId: user1, paceMs: 0 }),
        (err) => err.statusCode === 409
      );

      // Different user is completely isolated (idle)
      assert.strictEqual(fullAuditService.getFullAuditStatus(user2).running, false);

      const doneState = await waitForFullAuditDone(user1);
      assert.strictEqual(doneState.running, false);
      assert.strictEqual(doneState.completed, 2);
      assert.strictEqual(doneState.succeeded, 2);
      assert.strictEqual(doneState.pitched, 2);
      assert.strictEqual(doneState.failed, 0);
      assert.strictEqual(doneState.skipped, 1);
      assert.ok(doneState.finishedAt instanceof Date);
      assert.strictEqual(persistedUpdates.length, 2);
      assert.ok(persistedUpdates.every(u => u.set.pitchPlaybook.firstMessage.includes("I'm Karan")));

      // 3. Stop full audit mid-run
      const manyLeads = Array.from({ length: 6 }, (_, i) => ({
        _id: new mongoose.Types.ObjectId(),
        userId: user2,
        name: `Stop Lead ${i}`,
        websiteStatus: 'NO_WEBSITE',
      }));
      Lead.find = () => ({ sort: () => ({ lean: async () => manyLeads }) });
      axios.post = async () => {
        await new Promise(r => setTimeout(r, 60));
        return {
          data: { choices: [{ message: { content: JSON.stringify({ overallScore: 0, firstMessage: 'Hi', callerIntro: 'Hi', openingHook: 'Hi', followUps: [] }) } }] },
        };
      };

      await fullAuditService.startFullAudit({ userId: user2, senderName: 'Zoya', paceMs: 30 });
      const stopRes = fullAuditService.stopFullAudit(user2);
      assert.strictEqual(stopRes.stopped, true);
      assert.strictEqual(stopRes.state.stopRequested, true);
      const stoppedDone = await waitForFullAuditDone(user2);
      assert.strictEqual(stoppedDone.running, false);
      assert.strictEqual(stoppedDone.stopRequested, true);
      assert.ok(stoppedDone.completed < 6, `Expected stop to halt remaining leads, completed=${stoppedDone.completed}`);

      // 3b. Batch full audit with dead Vertex (404) falls back to Direct Gemini and skips repeated Vertex calls via cooldown
      const origGetModel = GoogleGenerativeAI.prototype.getGenerativeModel;
      try {
        await withEnv(
          {
            VERTEX_DISABLED: undefined,
            VERTEX_LOCATION: undefined,
            VERTEX_MODEL: undefined,
            GEMINI_MODEL: undefined,
            AI_GATEWAY_URL: '',
            AI_API_KEY: '',
            GEMINI_API_KEY: 'gem-batch-secret',
          },
          async () => {
            const batchUser = new mongoose.Types.ObjectId();
            const batchLeads = Array.from({ length: 4 }, (_, i) => ({
              _id: new mongoose.Types.ObjectId(),
              userId: batchUser,
              name: `Batch Lead ${i}`,
              websiteStatus: 'NO_WEBSITE',
            }));
            let vertexHits = 0;
            let geminiHits = 0;

            aiService._setVertexForTest({
              projectId: 'proj-batch',
              auth: { getClient: async () => ({ getAccessToken: async () => ({ token: 'v-tok' }) }) },
            });
            axios.post = async () => {
              vertexHits += 1;
              const err = new Error('Publisher model `projects/proj-batch/locations/global/publishers/google/models/gemini-2.5-flash` was not found or your project does not have access to it.');
              err.response = { status: 404, data: { error: { message: err.message } } };
              throw err;
            };
            GoogleGenerativeAI.prototype.getGenerativeModel = function () {
              return {
                generateContent: async () => {
                  geminiHits += 1;
                  return {
                    response: {
                      text: () => JSON.stringify({
                        overallScore: 0,
                        strengths: ['Reviews'],
                        weaknesses: ['No site'],
                        designImpression: 'None',
                        seoIssues: [],
                        conversionIssues: [],
                        quickWins: [],
                        suggestedPitchAngle: 'Build site',
                        callerIntro: "I'm Karan from https://make4yu.com",
                        summary: 'Pitch',
                        temperature: 'hot',
                        decisionMaker: 'Owner',
                        bestChannel: 'WhatsApp',
                        bestTime: 'Morning',
                        openingHook: "Hello! I'm Karan",
                        talkingPoints: [{ issue: 'No site', impact: 'Lost leads', solution: 'Build', proofLine: '2 samples' }],
                        valueProposition: '2 free samples',
                        objections: [{ objection: 'Cost', response: 'Free samples' }],
                        closingAsk: 'Can I send?',
                        followUps: [{ day: 0, channel: 'WhatsApp', message: "I'm Karan checking in" }],
                        avoid: [],
                        firstMessage: "Hello! I'm Karan from https://make4yu.com",
                      }),
                    },
                  };
                },
              };
            };
            Lead.find = () => ({ sort: () => ({ lean: async () => batchLeads }) });
            Lead.findOneAndUpdate = async (filter, update) => ({ _id: filter._id, ...update.$set });

            await fullAuditService.startFullAudit({
              userId: batchUser,
              senderName: 'Karan',
              includePageSpeed: false,
              paceMs: 40,
            });
            const batchDone = await waitForFullAuditDone(batchUser);
            assert.strictEqual(batchDone.succeeded, 4);
            assert.strictEqual(batchDone.pitched, 4);
            assert.strictEqual(batchDone.failed, 0);
            assert.strictEqual(geminiHits, 8, '4 leads x (audit + pitch) = 8 Direct Gemini calls');
            assert.strictEqual(vertexHits, 6, `Expected only 1 failed Vertex cycle (6 calls), got ${vertexHits}`);
          }
        );
      } finally {
        aiService._setVertexForTest({ auth: null, projectId: null });
        GoogleGenerativeAI.prototype.getGenerativeModel = origGetModel;
      }

      // 4. Express HTTP route order + rate limiter test
      const token = jwt.sign({ id: user1.toString() }, process.env.JWT_SECRET, { algorithm: 'HS256' });
      User.findById = () => ({
        select: () => ({
          lean: async () => ({ _id: user1, name: 'Test User', senderName: 'Zoya' }),
        }),
      });

      const server = http.createServer(app);
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      const port = server.address().port;

      function localHttp(method, reqPath, bodyObj) {
        return new Promise((resolve, reject) => {
          const payload = bodyObj !== undefined ? JSON.stringify(bodyObj) : null;
          const req = http.request(
            {
              hostname: '127.0.0.1',
              port,
              path: reqPath,
              method,
              headers: {
                Authorization: `Bearer ${token}`,
                ...(payload
                  ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
                  : {}),
              },
            },
            (res) => {
              let raw = '';
              res.on('data', chunk => { raw += chunk; });
              res.on('end', () => {
                let parsed = raw;
                try { parsed = JSON.parse(raw); } catch { /* leave string */ }
                resolve({ status: res.statusCode, headers: res.headers, data: parsed });
              });
            }
          );
          req.on('error', reject);
          if (payload) req.write(payload);
          req.end();
        });
      }

      try {
        // Poll status 35 times (> expensiveLimiter's 30) — must ALL return 200 (pollingLimiter, not blocked by expensiveLimiter or apiLimiter)
        for (let i = 0; i < 35; i++) {
          const r = await localHttp('GET', '/api/analyze/full-audit/status');
          assert.strictEqual(r.status, 200);
          assert.ok('running' in r.data && 'logs' in r.data);
        }

        // POST /api/analyze/full-audit/start must hit fullAuditStart (not /:id) and carry RateLimit-Limit: 30
        Lead.find = () => ({ sort: () => ({ lean: async () => [] }) });
        const startHttp = await localHttp('POST', '/api/analyze/full-audit/start', { language: 'english' });
        assert.strictEqual(startHttp.status, 400);
        assert.ok(startHttp.data.error.includes('No leads found'));
        assert.strictEqual(String(startHttp.headers['ratelimit-limit']), '30');

        // POST /api/analyze/full-audit/stop must hit stop handler (not /:id)
        const stopHttp = await localHttp('POST', '/api/analyze/full-audit/stop', {});
        assert.strictEqual(stopHttp.status, 200);
        assert.strictEqual(stopHttp.data.stopped, false);

        // POST /api/analyze/:id must carry RateLimit-Limit: 30 from expensiveLimiter
        const analyzeHttp = await localHttp('POST', '/api/analyze/bad-id', {});
        assert.strictEqual(analyzeHttp.status, 400);
        assert.strictEqual(String(analyzeHttp.headers['ratelimit-limit']), '30');

        // POST /api/outreach/:id/generate must carry RateLimit-Limit: 30 from expensiveLimiter
        const outHttp = await localHttp('POST', '/api/outreach/bad-id/generate', {});
        assert.strictEqual(outHttp.status, 400);
        assert.strictEqual(String(outHttp.headers['ratelimit-limit']), '30');
      } finally {
        await new Promise(resolve => server.close(resolve));
      }
    });
  } finally {
    Lead.find = origLeadFind;
    Lead.findOneAndUpdate = origLeadFindOneAndUpdate;
    User.findById = origUserFindById;
    axios.post = origPost;
    axios.get = origGet;
  }
}

async function runTests() {
  await testAIServiceFixes();
  await testAnalyzerServiceFixes();
  await testOutreachAndPitchSenderName();
  await testOutreachQueueAndControllers();
  await testFullAuditWorkflowAndRates();
  console.log('ALL FULL AUDIT AND OUTREACH TESTS PASSED');
}

runTests().catch(err => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
