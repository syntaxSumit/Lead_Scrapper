const axios = require('axios');
const cheerio = require('cheerio');
const crypto = require('crypto');
const { externalApiQueue } = require('../../middleware/rateLimit');

const DDG_HTML_URL = 'https://html.duckduckgo.com/html/';
const PHONE_RE = /(?:\+?\d{1,3}[\s-]?)?(?:\(?\d{3,5}\)?[\s-]?)?\d{3,5}[\s-]?\d{4,5}/g;
const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
const DIRECTORY_OR_SOCIAL_RE = /instagram\.com|facebook\.com|fb\.com|justdial\.com|indiamart\.com|sulekha\.com|yelp\.com|yellowpages\.|linktr\.ee|wa\.me|linkedin\.com/i;

function decodeDdgHref(href) {
  if (!href) return null;
  if (href.startsWith('http') && !href.includes('duckduckgo.com/l/')) return href;
  try {
    const full = href.startsWith('//') ? `https:${href}` : href.startsWith('/') ? `https://duckduckgo.com${href}` : href;
    const parsed = new URL(full);
    const uddg = parsed.searchParams.get('uddg');
    return uddg || full;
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

function detectSourceLabel(url) {
  if (/instagram\.com/i.test(url)) return 'Instagram page';
  if (/facebook\.com|fb\.com/i.test(url)) return 'Facebook page';
  if (/justdial\.com/i.test(url)) return 'Justdial listing';
  if (/indiamart\.com/i.test(url)) return 'IndiaMART listing';
  if (/sulekha\.com/i.test(url)) return 'Sulekha listing';
  if (/yelp\.com/i.test(url)) return 'Yelp listing';
  return 'Public web listing';
}

async function runDdgQuery(searchQuery) {
  const res = await externalApiQueue(() =>
    axios.post(
      DDG_HTML_URL,
      new URLSearchParams({ q: searchQuery, kl: 'wt-wt' }).toString(),
      {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        timeout: 12000,
        validateStatus: () => true,
      }
    )
  );

  if (res.status !== 200 || typeof res.data !== 'string') {
    return [];
  }

  // Respect anti-bot / challenge gates — never attempt to bypass
  if (/anomaly-modal|botnet|captcha/i.test(res.data)) {
    console.warn('[webSocial] Search engine returned challenge page, skipping gracefully');
    return [];
  }

  const $ = cheerio.load(res.data);
  const items = [];

  $('.result').each((_, el) => {
    const a = $(el).find('a.result__a').first();
    const rawHref = a.attr('href');
    const url = decodeDdgHref(rawHref);
    const rawTitle = a.text().trim();
    const snippet = $(el).find('.result__snippet').text().trim();

    if (!url || !rawTitle) return;
    items.push({ url, rawTitle, snippet });
  });

  return items;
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
      console.warn('[webSocial] Query failed:', err.message);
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
      const isSocialOrDirectory = DIRECTORY_OR_SOCIAL_RE.test(r.url);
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

module.exports = { fetchWebSocialCandidates };
