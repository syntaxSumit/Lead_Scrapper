import { useState, useCallback, useRef } from 'react';
import toast from 'react-hot-toast';
import useStore from '../store';
import {
  getLeads,
  getStats,
  updateLead,
  deleteLead,
  deleteAllLeads,
  deleteSelectedLeads,
} from '../api/leads';

const PAGE_LIMIT = 200;
const AUTO_PAGE_CAP = 5; // Automatically hydrate up to 1,000 leads on load without hammering API limits
const BULK_DELETE_CHUNK = 200;

function mergeUniqueLeads(existing, incoming) {
  const map = new Map();
  for (const item of existing) {
    if (item?._id) map.set(item._id, item);
  }
  for (const item of incoming) {
    if (item?._id) map.set(item._id, item);
  }
  return Array.from(map.values());
}

export function useLeads() {
  const leads   = useStore(s => s.leads);
  const stats   = useStore(s => s.stats);
  const total   = useStore(s => s.total);
  const pages   = useStore(s => s.pages);
  const setLeadsData = useStore(s => s.setLeadsData);
  const setStats = useStore(s => s.setStats);
  const syncLead = useStore(s => s.syncLead);
  const updateLeadsState = useStore(s => s.updateLeadsState);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const fetchSeqRef = useRef(0);
  const loadedPageRef = useRef(1);

  const fetchLeads = useCallback(async (params = {}) => {
    const seq = ++fetchSeqRef.current;
    const limit = params.limit || PAGE_LIMIT;
    const showSpinner = useStore.getState().leads.length === 0;
    if (showSpinner) setLoading(true);
    try {
      const { data } = await getLeads({ ...params, page: params.page || 1, limit });
      if (seq !== fetchSeqRef.current) return;

      let accumulated = data.leads || [];
      loadedPageRef.current = params.page || 1;
      setLeadsData({ leads: accumulated, total: data.total || 0, pages: data.pages || 1 });
      setLoading(false);

      // Load remaining pages up to AUTO_PAGE_CAP so multi-niche searches >200 leads aren't hidden
      const totalPages = Math.min(data.pages || 1, AUTO_PAGE_CAP);
      if (!params.page && totalPages > 1) {
        for (let p = 2; p <= totalPages; p += 1) {
          if (seq !== fetchSeqRef.current) return;
          const nextRes = await getLeads({ ...params, page: p, limit });
          if (seq !== fetchSeqRef.current) return;
          loadedPageRef.current = p;
          accumulated = mergeUniqueLeads(accumulated, nextRes.data?.leads || []);
          setLeadsData({
            leads: accumulated,
            total: nextRes.data?.total ?? data.total,
            pages: nextRes.data?.pages ?? data.pages,
          });
        }
      }
    } catch {
      if (showSpinner) toast.error('Failed to load leads');
    } finally {
      if (seq === fetchSeqRef.current) setLoading(false);
    }
  }, [setLeadsData]);

  const loadMoreLeads = useCallback(async (loadAll = false) => {
    const state = useStore.getState();
    if (loadingMore || state.leads.length >= state.total) return;
    const seq = fetchSeqRef.current;
    const startPage = Math.max(loadedPageRef.current + 1, Math.floor(state.leads.length / PAGE_LIMIT) + 1);
    const endPage = loadAll ? Math.max(state.pages, startPage) : startPage;

    setLoadingMore(true);
    try {
      let current = state.leads;
      for (let p = startPage; p <= endPage; p += 1) {
        if (seq !== fetchSeqRef.current) break;
        const { data } = await getLeads({ page: p, limit: PAGE_LIMIT });
        if (seq !== fetchSeqRef.current) break;
        loadedPageRef.current = p;
        current = mergeUniqueLeads(current, data.leads || []);
        setLeadsData({ leads: current, total: data.total || current.length, pages: data.pages || 1 });
        if ((data.leads || []).length < PAGE_LIMIT) break;
      }
    } catch {
      toast.error('Failed to load remaining leads');
    } finally {
      setLoadingMore(false);
    }
  }, [loadingMore, setLeadsData]);

  const fetchStats = useCallback(async () => {
    try {
      const { data } = await getStats();
      setStats(data);
    } catch { /* non-critical */ }
  }, [setStats]);

  const patchLead = useCallback(async (id, data) => {
    try {
      const res = await updateLead(id, data);
      syncLead(res.data);
      toast.success('Lead updated');
      return res.data;
    } catch (err) {
      toast.error(err.response?.data?.error || 'Update failed');
    }
  }, [syncLead]);

  const removeLead = useCallback(async (id) => {
    try {
      await deleteLead(id);
      updateLeadsState(s => ({
        leads: s.leads.filter(l => l._id !== id),
        total: Math.max(0, s.total - 1),
      }));
      toast.success('Lead removed');
      await fetchStats();
    } catch {
      toast.error('Delete failed');
    }
  }, [fetchStats, updateLeadsState]);

  const removeAllLeads = useCallback(async () => {
    try {
      await deleteAllLeads();
      setLeadsData({ leads: [], total: 0, pages: 1 });
      toast.success('All leads deleted');
      await fetchStats();
      return true;
    } catch {
      toast.error('Failed to delete all leads');
      return false;
    }
  }, [fetchStats, setLeadsData]);

  const removeSelectedLeads = useCallback(async (ids) => {
    if (!ids || ids.length === 0) return false;
    try {
      let deletedTotal = 0;
      for (let i = 0; i < ids.length; i += BULK_DELETE_CHUNK) {
        const chunk = ids.slice(i, i + BULK_DELETE_CHUNK);
        const { data } = await deleteSelectedLeads(chunk);
        deletedTotal += data?.deletedCount ?? chunk.length;
      }
      const idSet = new Set(ids);
      updateLeadsState(s => ({
        leads: s.leads.filter(l => !idSet.has(l._id)),
        total: Math.max(0, s.total - deletedTotal),
      }));
      toast.success(`${deletedTotal} lead${deletedTotal === 1 ? '' : 's'} deleted`);
      await fetchStats();
      return true;
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to delete selected leads');
      return false;
    }
  }, [fetchStats, updateLeadsState]);

  return {
    leads,
    stats,
    total,
    pages,
    loading,
    loadingMore,
    fetchLeads,
    loadMoreLeads,
    fetchStats,
    syncLead,
    patchLead,
    removeLead,
    removeAllLeads,
    removeSelectedLeads,
  };
}
