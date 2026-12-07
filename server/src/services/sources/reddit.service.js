const axios = require('axios');
const { externalApiQueue } = require('../../middleware/rateLimit');

const REDDIT_SEARCH_URL = 'https://www.reddit.com/search.json';
const USER_AGENT = 'LeadScout/1.0 (agency client discovery)';

// Skip posts from freelancers/agencies selling services — we only want potential buyers
const SELLER_POST_RE = /^\[?\s*for\s*hire\s*\]?|offering\s+web|i\s+will\s+build\s+your|we\s+build\s+websites|hire\s+me|my\s+portfolio/i;
const BUYER_INTENT_RE = /need\s+a?\s*website|looking\s+for\s+(?:a\s+)?(?:web\s*developer|web\s*designer|website|agency|freelancer)|website\s+redesign|build\s+(?:a|me\s+a|our)\s+website|\[hiring\]/i;
const URL_RE = /https?:\/\/[^\s)>\]]+/i;
const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;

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
      const res = await externalApiQueue(() =>
        axios.get(REDDIT_SEARCH_URL, {
          params: { q, sort: 'new', limit: Math.min(limit * 2, 40), t: 'month' },
          headers: { 'User-Agent': USER_AGENT },
          timeout: 12000,
          validateStatus: () => true,
        })
      );

      if (res.status !== 200) {
        console.warn(`[reddit] HTTP ${res.status} for query`);
        continue;
      }
      posts = (res.data?.data?.children || []).map(c => c.data).filter(Boolean);
    } catch (err) {
      console.warn('[reddit] Search failed:', err.message);
      continue;
    }

    for (const post of posts) {
      if (!post.id || seenIds.has(post.id)) continue;
      seenIds.add(post.id);

      const title = (post.title || '').trim();
      const body = (post.selftext || '').trim();
      const fullText = `${title}\n${body}`;

      if (!title || SELLER_POST_RE.test(title)) continue;
      if (!BUYER_INTENT_RE.test(fullText)) continue;

      const emailMatch = fullText.match(EMAIL_RE);
      const urlMatch = body.match(URL_RE);
      const mentionedUrl = urlMatch && !/reddit\.com|redd\.it/i.test(urlMatch[0]) ? urlMatch[0] : null;
      const postUrl = `https://www.reddit.com${post.permalink}`;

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

module.exports = { fetchRedditCandidates };
