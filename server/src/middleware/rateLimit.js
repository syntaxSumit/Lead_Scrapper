const rateLimit = require('express-rate-limit');
const pLimit = require('p-limit');

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 150,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) =>
    req.method === 'GET' &&
    (req.path === '/places/swarm/status' ||
      req.path === '/analyze/full-audit/status' ||
      req.path === '/whatsapp/status' ||
      req.path === '/whatsapp/campaign/status' ||
      req.path === '/health'),
  message: { error: 'Too many requests, please slow down.' },
});

const pollingLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 900,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Polling too fast, please slow down.' },
});

const expensiveLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many search/AI requests. Please wait a few minutes.' },
});

// HIGH-04: Strict limiter for failed auth attempts — 5 failed req / 15 min
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many login attempts. Please wait 15 minutes.' },
  skipSuccessfulRequests: true,
});

// shortcut: in-process concurrency cap; upgrade to BullMQ+Redis if jobs need persistence across restarts
const externalApiQueue = pLimit(3); // max 3 concurrent outbound API calls

module.exports = { apiLimiter, pollingLimiter, expensiveLimiter, authLimiter, externalApiQueue };
