import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { getSavedSearches, deleteSavedSearch } from '../../api/places.js';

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
              onClick={() => onRun({
                ...s,
                lat: s.filters?.lat ?? s.lat,
                lng: s.filters?.lng ?? s.lng,
              })}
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
