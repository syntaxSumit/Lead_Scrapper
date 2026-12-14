const { safeGet } = require('../utils/safeHttp');

const SOCIAL_DOMAINS = [
  'facebook.com',
  'fb.com',
  'instagram.com',
  'twitter.com',
  'x.com',
  'linktr.ee',
  'linktree.com',
  'wa.me',
  'whatsapp.com',
  'youtube.com',
  'youtu.be',
  'linkedin.com',
  'justdial.com',
  'indiamart.com',
  'sulekha.com',
  'yelp.com',
];
const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const IGNORED_EMAIL_RE = /\.(png|jpe?g|gif|svg|webp|css|js)$|@(example\.com|sentry\.io|wixpress\.com|w3\.org|schema\.org)/i;

function getHostname(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    return new URL(withProto).hostname.toLowerCase().replace(/\.+$/, '');
  } catch {
    return '';
  }
}

function isSocialOrDirectoryUrl(rawUrl) {
  const hostname = getHostname(rawUrl);
  if (!hostname) return false;
  return SOCIAL_DOMAINS.some(domain => hostname === domain || hostname.endsWith(`.${domain}`));
}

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
  if (isSocialOrDirectoryUrl(url)) return { status: 'SOCIAL_ONLY', email: null };

  try {
    // shortcut: 4s fast SSRF-safe probe; prevents search stalls & internal network access
    const res = await safeGet(url, {
      timeout: 4000,
      maxRedirects: 3,
      maxContentLength: 2000000,
      maxBodyLength: 2000000,
      validateStatus: () => true,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) LeadScout/1.0' },
    });
    const status = res.status >= 400 ? 'BROKEN' : 'HAS_WEBSITE';
    const email = status === 'HAS_WEBSITE' && typeof res.data === 'string'
      ? extractEmail(res.data.slice(0, 250000))
      : null;
    return { status, email };
  } catch (err) {
    // Large valid HTML sites exceeding maxContentLength should not be misclassified as BROKEN
    if (err?.code === 'ERR_BAD_RESPONSE' && /maxContentLength/i.test(err.message || '')) {
      return { status: 'HAS_WEBSITE', email: null };
    }
    return { status: 'BROKEN', email: null };
  }
}

async function detectWebsiteStatus(url) {
  const { status } = await detectWebsiteInfo(url);
  return status;
}

module.exports = { detectWebsiteStatus, detectWebsiteInfo, extractEmail, isSocialOrDirectoryUrl, getHostname };
