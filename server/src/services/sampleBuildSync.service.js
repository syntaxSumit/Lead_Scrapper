/**
 * Sends leads to the make4yu Sample Builds dashboard (https://samplebuild.make4yu.com).
 * Fire-and-forget: it never slows down or breaks a search. Does nothing unless
 * SAMPLEBUILD_URL and SAMPLEBUILD_INGEST_KEY are set in server/.env.
 */
const URL_ = (process.env.SAMPLEBUILD_URL || '').replace(/\/$/, '');
const KEY = process.env.SAMPLEBUILD_INGEST_KEY || '';
const enabled = () => !!(URL_ && KEY);

let queue = [];
let timer = null;

function slim(l) {
  if (!l || !l.name) return null;
  return {
    place_id: l.place_id, name: l.name, category: l.category, address: l.address, country: l.country,
    phone: l.phone, email: l.email, rating: l.rating, reviewCount: l.reviewCount, mapsUrl: l.mapsUrl,
    websiteUrl: l.websiteUrl, websiteStatus: l.websiteStatus, leadScore: l.leadScore, scoreLabel: l.scoreLabel,
    lat: l.lat, lng: l.lng, openingHours: l.openingHours, searchQuery: l.searchQuery, source: l.source,
    sourceUrl: l.sourceUrl, intentSignal: l.intentSignal, pipelineStatus: l.pipelineStatus,
    analysis: l.analysis && !l.analysis.error ? l.analysis : undefined,
    pitchPlaybook: l.pitchPlaybook || undefined,
  };
}

async function flush() {
  timer = null;
  const batch = queue.splice(0, 200);
  if (!batch.length) return;
  try {
    const res = await fetch(`${URL_}/api/ingest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ingest-key': KEY },
      body: JSON.stringify({ leads: batch }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) console.warn('[samplebuild] ingest failed', res.status, (await res.text()).slice(0, 200));
  } catch (err) {
    console.warn('[samplebuild] ingest error', err.message);
  }
  if (queue.length) timer = setTimeout(flush, 200);
}

/** Queue leads (plain objects or mongoose docs) to send. */
function syncLeads(leads) {
  if (!enabled() || !leads) return;
  for (const l of [].concat(leads)) {
    const s = slim(l && typeof l.toObject === 'function' ? l.toObject() : l);
    if (s) queue.push(s);
  }
  if (!timer) timer = setTimeout(flush, 1500);
}

module.exports = { syncLeads };
