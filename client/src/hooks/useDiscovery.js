import { useState, useRef, useCallback } from 'react';
import toast from 'react-hot-toast';
import { searchPlaces } from '../api/places';

const SOURCE_SHORT = {
  google_maps: 'Maps',
  web_social: 'Web/Social',
  reddit: 'Reddit',
};

export function useDiscovery(onSuccess) {
  const [loading, setLoading] = useState(false);
  const inFlightRef = useRef(false);

  const discover = useCallback(async (params) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setLoading(true);
    try {
      const { data } = await searchPlaces(params);
      const breakdown = data.sourceStats
        ? Object.entries(data.sourceStats)
            .map(([k, v]) => `${SOURCE_SHORT[k] || k}: ${v}`)
            .join(', ')
        : '';
      toast.success(breakdown ? `Found ${data.count} leads (${breakdown})` : `Found ${data.count} leads`);
      if (Array.isArray(data.warnings) && data.warnings.length > 0) {
        toast(`Partial warning: ${data.warnings[0]}`, { icon: '⚠️' });
      }
      await onSuccess?.(data.leads);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Search failed');
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  }, [onSuccess]);

  return { discover, loading };
}
