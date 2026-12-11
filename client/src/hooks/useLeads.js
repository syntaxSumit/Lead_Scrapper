import { useState, useCallback } from 'react';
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

  const fetchLeads = useCallback(async (params = {}) => {
    const showSpinner = useStore.getState().leads.length === 0;
    if (showSpinner) setLoading(true);
    try {
      const { data } = await getLeads(params);
      setLeadsData({ leads: data.leads, total: data.total, pages: data.pages });
    } catch {
      if (showSpinner) toast.error('Failed to load leads');
    } finally {
      setLoading(false);
    }
  }, [setLeadsData]);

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
    } catch {
      toast.error('Update failed');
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
      await deleteSelectedLeads(ids);
      const idSet = new Set(ids);
      updateLeadsState(s => ({
        leads: s.leads.filter(l => !idSet.has(l._id)),
        total: Math.max(0, s.total - ids.length),
      }));
      toast.success(`${ids.length} lead${ids.length > 1 ? 's' : ''} deleted`);
      await fetchStats();
      return true;
    } catch {
      toast.error('Failed to delete selected leads');
      return false;
    }
  }, [fetchStats, updateLeadsState]);

  return {
    leads,
    stats,
    total,
    pages,
    loading,
    fetchLeads,
    fetchStats,
    syncLead,
    patchLead,
    removeLead,
    removeAllLeads,
    removeSelectedLeads,
  };
}
