import { create } from 'zustand';
import { persist } from 'zustand/middleware';

const useStore = create(
  persist(
    (set) => ({
      // Auth
      token: null,
      user:  null,
      setAuth:  (token, user) => set({ token, user }),
      logout:   () => set({ token: null, user: null, view: 'table', filters: {}, selectedLeads: [], leads: [], stats: null, total: 0, pages: 1 }),

      // Leads cache (in-memory only so Back navigation renders instantly)
      leads: [],
      stats: null,
      total: 0,
      pages: 1,
      setLeadsData: ({ leads, total, pages }) => set({ leads, total, pages }),
      setStats: (stats) => set({ stats }),
      syncLead: (updated) => set(s => (
        updated?._id
          ? { leads: s.leads.map(l => l._id === updated._id ? updated : l) }
          : s
      )),
      updateLeadsState: (updater) => set(updater),

      // Theme
      darkMode: true,
      toggleDarkMode: () => set(s => ({ darkMode: !s.darkMode })),

      // Filters (dashboard)
      filters: {},
      setFilters: (filters) => set({ filters }),

      // Selected leads for bulk ops
      selectedLeads: [],
      setSelectedLeads: (selectedLeads) => set({ selectedLeads }),

      // Active view: 'table' | 'map'
      view: 'table',
      setView: (view) => set({ view }),
    }),
    {
      name: 'leadscout-store',
      partialize: s => ({ token: s.token, user: s.user, darkMode: s.darkMode }),
    }
  )
);

export default useStore;
