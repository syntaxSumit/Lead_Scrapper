const axios = require('axios');

const SOCIAL_RE = /facebook\.com|instagram\.com|twitter\.com|x\.com|linktr\.ee|linktree\.com|wa\.me|whatsapp\.com|youtube\.com|linkedin\.com/i;
const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const IGNORED_EMAIL_RE = /\.(png|jpe?g|gif|svg|webp|css|js)$|@(example\.com|sentry\.io|wixpress\.com|w3\.org|schema\.org)/i;

function extractEmail(html) {
  if (!html || typeof html !== 'string') return null;
  // Prefer explicit mailto: links first, then scan visible text snippet
  const mailtoMatch = html.match(/mailto:([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i);
  if (mailtoMatch && !IGNORED_EMAIL_RE.test(mailtoMatch[1])) {
    return mailtoMatch[1].toLowerCase();
  }
  const matches = html.slice(0, 150000).match(EMAIL_RE) || [];
  const valid = matches.find(m => !IGNORED_EMAIL_RE.test(m));
  return valid ? valid.toLowerCase() : null;
}

async function detectWebsiteInfo(url) {
  if (!url) return { status: 'NO_WEBSITE', email: null };
  if (SOCIAL_RE.test(url)) return { status: 'SOCIAL_ONLY', email: null };

  try {
    // shortcut: 3s fast probe; prevents search stalls on slow/unreachable sites
    const res = await axios.get(url, {
      timeout: 3000,
      maxRedirects: 3,
      maxContentLength: 500000,
      validateStatus: () => true,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) LeadScout/1.0' },
    });
    const status = res.status >= 400 ? 'BROKEN' : 'HAS_WEBSITE';
    const email = status === 'HAS_WEBSITE' ? extractEmail(res.data) : null;
    return { status, email };
  } catch {
    return { status: 'BROKEN', email: null };
  }
}

async function detectWebsiteStatus(url) {
  const { status } = await detectWebsiteInfo(url);
  return status;
}

module.exports = { detectWebsiteStatus, detectWebsiteInfo, extractEmail };
