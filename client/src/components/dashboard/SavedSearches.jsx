import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { getSavedSearches, deleteSavedSearch } from '../../api/places.js';

function buildSearchPayload(saved) {
  const rawLat = saved.filters?.lat ?? saved.lat;
  const rawLng = saved.filters?.lng ?? saved.lng;
  const lat = rawLat != null && rawLat !== '' ? Number(rawLat) : undefined;
  const lng = rawLng != null && rawLng !== '' ? Number(rawLng) : undefined;
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lng);

  const fallbackNiche = Array.isArray(saved.niches) && saved.niches.length > 0 ? saved.niches[0] : undefined;
  const category = saved.category || fallbackNiche;

  const payload = {
    query: saved.query || undefined,
    category: category || undefined,
    location: saved.location || undefined,
    state: saved.state || undefined,
    country: saved.country || undefined,
    radius: saved.radius ?? undefined,
    limit: saved.limit ?? undefined,
    onlyNeedWebsite: saved.onlyNeedWebsite !== undefined ? saved.onlyNeedWebsite : true,
    sources: Array.isArray(saved.sources) && saved.sources.length > 0 ? saved.sources : undefined,
    lat: hasCoords ? lat : undefined,
    lng: hasCoords ? lng : undefined,
  };

  return Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== undefined));
}

export default function SavedSearches({ onRun, refreshKey = 0, disabled = false }) {
  const [searches, setSearches] = useState([]);

  useEffect(() => {
    let cancelled = false;
    getSavedSearches()
      .then(r => { if (!cancelled) setSearches(r.data || []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [refreshKey]);

  async function remove(id) {
    try {
      await deleteSavedSearch(id);
      setSearches(s => s.filter(x => x._id !== id));
      toast.success('Saved search removed');
    } catch {
      toast.error('Delete failed');
    }
  }

  function handleRun(saved) {
    const payload = buildSearchPayload(saved);
    const redditOnly = Array.isArray(payload.sources) && payload.sources.every(src => src === 'reddit');
    if (!payload.category && !payload.query && !redditOnly) {
      toast.error('This saved search has no category or query');
      return;
    }
    if (Array.isArray(saved.niches) && saved.niches.length > 1 && !saved.category && !saved.query) {
      toast(`Running primary niche "${payload.category}" from saved swarm`, { icon: 'ℹ️' });
    }
    onRun(payload);
  }

  if (searches.length === 0) return null;

  return (
    <div>
      <p className="text-xs font-medium text-muted mb-2">Saved Searches</p>
      <div className="flex flex-wrap gap-2">
        {searches.map(s => (
          <div key={s._id} className="flex items-center gap-1 bg-surface2 border border-border rounded-lg px-2 py-1">
            <button
              type="button"
              disabled={disabled}
              className="text-xs text-slate-300 hover:text-emerald-400 transition-colors disabled:opacity-50"
              onClick={() => handleRun(s)}
            >
              {s.name}
            </button>
            <button
              type="button"
              disabled={disabled}
              className="text-slate-500 hover:text-red-400 transition-colors ml-1 disabled:opacity-50"
              onClick={() => remove(s._id)}
              aria-label={`Delete ${s.name}`}
            >
              ×
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
