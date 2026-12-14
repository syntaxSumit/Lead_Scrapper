const https = require('https');
const axios = require('axios');
const { externalApiQueue } = require('../../middleware/rateLimit');
const { sanitizeHttpUrl } = require('../../utils/safeHttp');

const REDDIT_SEARCH_URL = 'https://www.reddit.com/search.json';
const OLD_REDDIT_SEARCH_URL = 'https://old.reddit.com/search.json';
const REDDIT_SEARCH_URLS = [REDDIT_SEARCH_URL, OLD_REDDIT_SEARCH_URL];
const ipv4Agent = new https.Agent({ family: 4 });
const USER_AGENT = 'LeadScout/1.0 (agency client discovery)';

// Skip posts from freelancers/agencies selling services — we only want potential buyers
const SELLER_POST_RE = /^\[?\s*for\s*hire\s*\]?|offering\s+web|i\s+will\s+build\s+your|we\s+build\s+websites|hire\s+me|my\s+portfolio/i;
const BUYER_INTENT_RE = /need\s+a?\s*website|looking\s+for\s+(?:a\s+)?(?:web\s*developer|web\s*designer|website|agency|freelancer)|website\s+redesign|build\s+(?:a|me\s+a|our)\s+website|\[hiring\]/i;
const URL_RE = /https?:\/\/[^\s)>\]]+/i;
const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;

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

async function searchRedditPosts(searchQuery, limit) {
  let lastErr = null;

  for (let i = 0; i < REDDIT_SEARCH_URLS.length; i++) {
    const endpoint = REDDIT_SEARCH_URLS[i];
    const hasFallback = i < REDDIT_SEARCH_URLS.length - 1;
    let res;
    try {
      res = await externalApiQueue(() =>
        axios.get(endpoint, {
          params: { q: searchQuery, sort: 'new', limit: Math.min(limit * 2, 40), t: 'month' },
          headers: { 'User-Agent': USER_AGENT },
          httpsAgent: ipv4Agent,
          timeout: 12000,
          validateStatus: () => true,
        })
      );
    } catch (err) {
      lastErr = err;
      console.warn(`[reddit] ${endpoint} failed:`, formatRequestError(err));
      continue;
    }

    if (res.status === 200) {
      return (res.data?.data?.children || []).map(c => c.data).filter(Boolean);
    }

    if (res.status === 403 || res.status === 429) {
      console.warn(`[reddit] HTTP ${res.status} from ${endpoint}${hasFallback ? ', trying fallback' : ''}`);
      continue;
    }

    console.warn(`[reddit] HTTP ${res.status} for query`);
    return [];
  }

  if (lastErr) {
    throw new Error(formatRequestError(lastErr));
  }
  return [];
}

async function fetchRedditCandidates({ category, query, fullLocation, country, limit = 20 }) {
  const term = (category || query || '').trim();
  const loc = (fullLocation || country || '').trim();

  // Combine buyer-intent phrases with category/location when meaningful
  const intentBase = '("need a website" OR "looking for a web developer" OR "website redesign" OR "build a website")';
  const queries = [
    term ? `${intentBase} ${term}` : intentBase,
    loc ? `${intentBase} ${loc}` : null,
  ].filter(Boolean);

  const seenIds = new Set();
  const candidates = [];

  for (const q of queries) {
    if (candidates.length >= limit * 2) break;

    let posts = [];
    try {
      posts = await searchRedditPosts(q, limit);
    } catch (err) {
      console.warn('[reddit] Search failed:', formatRequestError(err));
      continue;
    }

    for (const post of posts) {
      if (!post.id || seenIds.has(post.id)) continue;
      seenIds.add(post.id);

      const title = (post.title || '').trim();
      const body = (post.selftext || '').trim();
      const fullText = `${title}\n${body}`;

      if (!title || SELLER_POST_RE.test(title) || SELLER_POST_RE.test(body)) continue;
      if (!BUYER_INTENT_RE.test(fullText)) continue;

      const emailMatch = fullText.match(EMAIL_RE);
      const urlMatches = body.match(new RegExp(URL_RE.source, 'gi')) || [];
      let mentionedUrl = null;
      for (const rawMatch of urlMatches) {
        const cleaned = rawMatch.replace(/[.,;:!?'"]+$/g, '');
        if (!cleaned || /reddit\.com|redd\.it/i.test(cleaned)) continue;
        const candidateUrl = sanitizeHttpUrl(cleaned);
        if (candidateUrl) {
          mentionedUrl = candidateUrl;
          break;
        }
      }
      const postUrl = sanitizeHttpUrl(`https://www.reddit.com${post.permalink}`);

      candidates.push({
        place_id: `reddit:${post.id}`,
        name: title.slice(0, 120),
        category: term || `r/${post.subreddit}`,
        address: `Reddit r/${post.subreddit} • u/${post.author}`,
        country: country || undefined,
        email: emailMatch ? emailMatch[0].toLowerCase() : undefined,
        websiteUrl: mentionedUrl,
        websiteStatus: mentionedUrl ? undefined : 'NO_WEBSITE',
        source: 'reddit',
        sourceUrl: postUrl,
        intentSignal: body ? body.replace(/\s+/g, ' ').slice(0, 180) : title,
      });
    }
  }

  return candidates;
}

module.exports = {
  fetchRedditCandidates,
  REDDIT_SEARCH_URL,
  OLD_REDDIT_SEARCH_URL,
  REDDIT_SEARCH_URLS,
  formatRequestError,
  ipv4Agent,
};
