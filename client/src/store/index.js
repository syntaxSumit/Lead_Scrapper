import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export const BLANK_FILTERS = {
  search: '',
  source: '',
  websiteStatus: '',
  scoreLabel: '',
  pipelineStatus: '',
  hasEmail: false,
};

const useStore = create(
  persist(
    (set) => ({
      // Auth
      token: null,
      user:  null,
      setAuth:  (token, user) => set({ token, user }),
      setUser:  (user) => set({ user }),
      logout:   () => set({
        token: null,
        user: null,
        waConnected: false,
        view: 'table',
        searchOpen: true,
        filters: { ...BLANK_FILTERS },
        selectedLeads: [],
        leads: [],
        stats: null,
        total: 0,
        pages: 1,
      }),

      // WhatsApp connection status shared across Dashboard & LeadDetail
      waConnected: false,
      setWaConnected: (waConnected) => set({ waConnected: Boolean(waConnected) }),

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

      // Dashboard UI state (persists across /leads/:id Back navigation)
      searchOpen: true,
      setSearchOpen: (searchOpen) => set({ searchOpen }),
      filters: { ...BLANK_FILTERS },
      setFilters: (filters) => set({ filters }),
      resetFilters: () => set({ filters: { ...BLANK_FILTERS } }),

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
