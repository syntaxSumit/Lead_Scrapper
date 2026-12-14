const https = require('https');
const axios = require('axios');
const cheerio = require('cheerio');
const crypto = require('crypto');
const { externalApiQueue } = require('../../middleware/rateLimit');
const { sanitizeHttpUrl } = require('../../utils/safeHttp');
const { isSocialOrDirectoryUrl, getHostname } = require('../websiteDetect.service');

const DDG_HTML_URL = 'https://html.duckduckgo.com/html/';
const DDG_LITE_URL = 'https://lite.duckduckgo.com/lite/';
const DDG_URLS = [DDG_HTML_URL, DDG_LITE_URL];
const ipv4Agent = new https.Agent({ family: 4 });
const PHONE_RE = /(?:\+?\d{1,3}[\s-]?)?(?:\(?\d{3,5}\)?[\s-]?)?\d{3,5}[\s-]?\d{4,5}/g;
const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;

function isDirectoryOrSocialUrl(rawUrl) {
  if (isSocialOrDirectoryUrl(rawUrl)) return true;
  const host = getHostname(rawUrl);
  return Boolean(host && /(^|\.)yellowpages\.[a-z]{2,}(\.[a-z]{2,})?$/i.test(host));
}

function decodeDdgHref(href) {
  if (!href) return null;
  if (href.startsWith('http') && !href.includes('duckduckgo.com/l/')) return sanitizeHttpUrl(href);
  try {
    const full = href.startsWith('//') ? `https:${href}` : href.startsWith('/') ? `https://duckduckgo.com${href}` : href;
    const parsed = new URL(full);
    const uddg = parsed.searchParams.get('uddg');
    return sanitizeHttpUrl(uddg || full);
  } catch {
    return null;
  }
}

function cleanBusinessTitle(title) {
  if (!title) return '';
  return title
    .replace(/\s*[-|•–]\s*(Instagram|Facebook|Justdial|IndiaMART|Sulekha|Yelp|LinkedIn|Photos and videos).*$/i, '')
    .replace(/\(@[^)]+\)/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

function extractPhoneFromSnippet(text) {
  if (!text) return undefined;
  const matches = text.match(PHONE_RE) || [];
  for (const m of matches) {
    const digits = m.replace(/\D/g, '');
    // Accept realistic phone lengths (10-13 digits), skip years/zip-only numbers
    if (digits.length >= 10 && digits.length <= 13) {
      return m.trim();
    }
  }
  return undefined;
}

function extractEmailFromSnippet(text) {
  if (!text) return undefined;
  const m = text.match(EMAIL_RE);
  return m ? m[0].toLowerCase() : undefined;
}

function hostMatches(host, domain) {
  return host === domain || host.endsWith(`.${domain}`);
}

function detectSourceLabel(url) {
  const host = getHostname(url);
  if (hostMatches(host, 'instagram.com')) return 'Instagram page';
  if (hostMatches(host, 'facebook.com') || hostMatches(host, 'fb.com')) return 'Facebook page';
  if (hostMatches(host, 'justdial.com')) return 'Justdial listing';
  if (hostMatches(host, 'indiamart.com')) return 'IndiaMART listing';
  if (hostMatches(host, 'sulekha.com')) return 'Sulekha listing';
  if (hostMatches(host, 'yelp.com')) return 'Yelp listing';
  return 'Public web listing';
}

/**
 * Unwrap AggregateError / AxiosError into a concise single-line message.
 */
function formatRequestError(err) {
  if (!err) return 'Unknown request error';
  const nested = Array.isArray(err.errors)
    ? err.errors
    : Array.isArray(err.cause?.errors)
      ? err.cause.errors
      : null;

  if (nested && nested.length > 0) {
    const parts = [];
    for (const sub of nested) {
      const code = sub?.code && (!sub?.message || !sub.message.includes(sub.code)) ? `${sub.code}: ` : '';
      const msg = `${code}${sub?.message || sub?.code || String(sub)}`.trim();
      if (msg && !parts.includes(msg)) parts.push(msg);
    }
    if (parts.length > 0) return parts.join('; ');
  }

  if (err.response?.status) {
    return `HTTP ${err.response.status}${err.message ? ` (${err.message})` : ''}`;
  }

  const code = err.code && (!err.message || !err.message.includes(err.code)) ? `${err.code}: ` : '';
  return `${code}${err.message || 'Request failed'}`;
}

function parseDdgHtml(html) {
  const $ = cheerio.load(html);
  const items = [];

  $('.result').each((_, el) => {
    const a = $(el).find('a.result__a, a.result-link').first();
    const url = decodeDdgHref(a.attr('href'));
    const rawTitle = a.text().trim();
    const snippet = $(el).find('.result__snippet, .result-snippet').text().trim();

    if (!url || !rawTitle) return;
    items.push({ url, rawTitle, snippet });
  });

  if (items.length > 0) return items;

  // DuckDuckGo Lite layout: <a class="result-link"> with snippet in same or next <tr>
  const liteLinks = $('a.result-link');
  if (liteLinks.length > 0) {
    liteLinks.each((_, el) => {
      const a = $(el);
      const url = decodeDdgHref(a.attr('href'));
      const rawTitle = a.text().trim();
      if (!url || !rawTitle || /duckduckgo\.com/i.test(url)) return;

      const row = a.closest('tr');
      const nextRow = row.next('tr');
      const snippet =
        row.find('.result-snippet').text().trim() ||
        (nextRow.hasClass('result-snippet') ? nextRow.text().trim() : '') ||
        nextRow.find('.result-snippet').text().trim() ||
        a.parent().find('.result-snippet').text().trim();
      items.push({ url, rawTitle, snippet });
    });
    return items;
  }

  // Fallback for Lite table links without .result-link class
  $('table a[href]').each((_, el) => {
    const a = $(el);
    const url = decodeDdgHref(a.attr('href'));
    const rawTitle = a.text().trim();
    if (!url || !rawTitle) return;
    if (!/^https?:\/\//i.test(url) || /duckduckgo\.com/i.test(url)) return;

    const row = a.closest('tr');
    const nextRow = row.next('tr');
    const nextSnippet = nextRow.find('.result-snippet').text().trim();
    const snippet =
      row.find('.result-snippet').text().trim() ||
      nextSnippet ||
      (nextRow.find('a[href]').length === 0 ? nextRow.text().trim() : '');
    items.push({ url, rawTitle, snippet });
  });

  return items;
}

async function runDdgQuery(searchQuery) {
  const body = new URLSearchParams({ q: searchQuery, kl: 'wt-wt' }).toString();
  let lastErr = null;

  for (let i = 0; i < DDG_URLS.length; i++) {
    const endpoint = DDG_URLS[i];
    const hasFallback = i < DDG_URLS.length - 1;
    let res;
    try {
      res = await externalApiQueue(() =>
        axios.post(endpoint, body, {
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            'Accept-Language': 'en-US,en;q=0.9',
          },
          httpsAgent: ipv4Agent,
          timeout: 12000,
          validateStatus: () => true,
        })
      );
    } catch (err) {
      lastErr = err;
      console.warn(`[webSocial] ${endpoint} failed:`, formatRequestError(err));
      continue;
    }

    if (res.status !== 200 || typeof res.data !== 'string') {
      console.warn(`[webSocial] ${endpoint} returned HTTP ${res.status}${hasFallback ? ', trying fallback' : ''}`);
      continue;
    }

    // Respect anti-bot / challenge gates — never attempt to bypass
    if (/anomaly-modal|botnet|captcha/i.test(res.data)) {
      console.warn('[webSocial] Search engine returned challenge page, skipping gracefully');
      return [];
    }

    return parseDdgHtml(res.data);
  }

  if (lastErr) {
    throw new Error(formatRequestError(lastErr));
  }
  return [];
}

async function fetchWebSocialCandidates({ category, query, fullLocation, country, limit = 20 }) {
  const term = category || query;
  if (!term) return [];

  const loc = fullLocation || country || '';
  const queries = [
    `site:instagram.com OR site:facebook.com "${term}" ${loc} contact OR phone OR whatsapp`.trim(),
    `site:justdial.com OR site:indiamart.com OR site:yelp.com ${term} ${loc}`.trim(),
  ];

  const seenUrls = new Set();
  const candidates = [];

  for (const q of queries) {
    if (candidates.length >= limit * 2) break;
    let results = [];
    try {
      results = await runDdgQuery(q);
    } catch (err) {
      console.warn('[webSocial] Query failed:', formatRequestError(err));
      continue;
    }

    for (const r of results) {
      if (seenUrls.has(r.url)) continue;
      seenUrls.add(r.url);

      const name = cleanBusinessTitle(r.rawTitle);
      if (!name || name.length < 3) continue;

      const combinedText = `${r.rawTitle} ${r.snippet}`;
      const phone = extractPhoneFromSnippet(combinedText);
      const email = extractEmailFromSnippet(combinedText);
      const isSocialOrDirectory = isDirectoryOrSocialUrl(r.url);
      const idHash = crypto.createHash('sha1').update(r.url).digest('hex').slice(0, 16);

      candidates.push({
        place_id: `web:${idHash}`,
        name,
        category: term,
        address: loc || undefined,
        country: country || undefined,
        phone,
        email,
        websiteUrl: r.url,
        // Directory pages (Justdial/IndiaMART/Yelp/FB/IG) mean no standalone official site
        websiteStatus: isSocialOrDirectory ? 'SOCIAL_ONLY' : undefined,
        source: 'web_social',
        sourceUrl: r.url,
        intentSignal: `${detectSourceLabel(r.url)}: ${r.snippet.slice(0, 140)}`,
      });
    }
  }

  return candidates;
}

module.exports = {
  fetchWebSocialCandidates,
  DDG_HTML_URL,
  DDG_LITE_URL,
  DDG_URLS,
  parseDdgHtml,
  formatRequestError,
  ipv4Agent,
};
