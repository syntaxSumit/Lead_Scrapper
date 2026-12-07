import { useEffect, useState, useMemo } from 'react';
import StatsBar from '../components/dashboard/StatsBar.jsx';
import LeadTable from '../components/dashboard/LeadTable.jsx';
import LeadFilters from '../components/dashboard/LeadFilters.jsx';
import MapView from '../components/dashboard/MapView.jsx';
import SavedSearches from '../components/dashboard/SavedSearches.jsx';
import DiscoveryForm from '../components/discovery/DiscoveryForm.jsx';
import OutreachModal from '../components/outreach/OutreachModal.jsx';
import AutoOutreachModal from '../components/outreach/AutoOutreachModal.jsx';
import WhatsAppConnect from '../components/whatsapp/WhatsAppConnect.jsx';
import Button from '../components/ui/Button.jsx';
import { IconTarget, IconTable, IconMap, IconSearch, IconSend } from '../components/ui/Icons.jsx';
import { useLeads } from '../hooks/useLeads.js';
import { useDiscovery } from '../hooks/useDiscovery.js';
import { useAuth } from '../hooks/useAuth.js';
import useStore from '../store/index.js';

const BLANK_FILTERS = {
  search: '',
  source: '',
  websiteStatus: '',
  scoreLabel: '',
  pipelineStatus: '',
  hasEmail: false,
};

export default function Dashboard() {
  const {
    leads,
    stats,
    total,
    loading,
    fetchLeads,
    fetchStats,
    syncLead,
    patchLead,
    removeAllLeads,
    removeSelectedLeads,
  } = useLeads();
  const { handleLogout } = useAuth();
  const user = useStore(s => s.user);
  const view = useStore(s => s.view);
  const setView = useStore(s => s.setView);

  const [outreachLead, setOutreachLead] = useState(null);
  const [showAutoOutreach, setShowAutoOutreach] = useState(false);
  const [waConnected, setWaConnected] = useState(false);
  const [searchOpen, setSearchOpen] = useState(true);
  const [searchRefreshKey, setSearchRefreshKey] = useState(0);
  const [filters, setFilters] = useState(BLANK_FILTERS);

  const loadAllLeads = () => fetchLeads({ limit: 200 });

  const { discover, loading: searchLoading } = useDiscovery(async (found) => {
    await loadAllLeads();
    await fetchStats();
    setFilters(BLANK_FILTERS);
    if (found?.length > 0) setSearchOpen(false);
  });

  useEffect(() => {
    fetchLeads({ limit: 200 });
    fetchStats();
  }, [fetchLeads, fetchStats]);

  const filteredLeads = useMemo(() => {
    const q = filters.search.trim().toLowerCase();
    return leads.filter(l => {
      if (filters.source && (l.source || 'google_maps') !== filters.source) return false;
      if (filters.websiteStatus && l.websiteStatus !== filters.websiteStatus) return false;
      if (filters.scoreLabel && l.scoreLabel !== filters.scoreLabel) return false;
      if (filters.pipelineStatus && l.pipelineStatus !== filters.pipelineStatus) return false;
      if (filters.hasEmail && !l.email) return false;
      if (q) {
        const hay = `${l.name || ''} ${l.category || ''} ${l.address || ''} ${l.country || ''} ${l.phone || ''} ${l.email || ''} ${l.intentSignal || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [leads, filters]);

  const handleLeadUpdate = updated => {
    syncLead(updated);
    if (outreachLead && outreachLead._id === updated._id) {
      setOutreachLead(updated);
    }
    fetchStats();
  };

  const handleStageChange = async (id, pipelineStatus) => {
    await patchLead(id, { pipelineStatus });
    fetchStats();
  };

  const autoOutreachCount = leads.filter(
    l => ['NO_WEBSITE', 'BROKEN'].includes(l.websiteStatus) && l.phone && l.pipelineStatus === 'NEW'
  ).length;

  return (
    <div className="min-h-screen bg-base flex flex-col">
      {/* Top Navigation */}
      <header className="border-b border-emerald-950/80 bg-[#07130e]/90 backdrop-blur-xl sticky top-0 z-30 px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-emerald-600 via-emerald-500 to-teal-500 flex items-center justify-center text-white shadow-md shadow-emerald-950/50 border border-emerald-400/30">
            <IconTarget className="w-5 h-5 text-white" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-bold text-base tracking-tight bg-gradient-to-r from-emerald-200 via-white to-slate-200 bg-clip-text text-transparent">
                LeadScout
              </span>
              <span className="inline-flex items-center gap-1.5 text-[10px] font-semibold tracking-wider uppercase px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-300 border border-emerald-500/30">
                make4yu
              </span>
            </div>
            <p className="text-[11px] text-slate-400 font-medium hidden sm:block">Global Lead Finder &amp; Outreach Workspace</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {!searchOpen && (
            <Button size="sm" variant="secondary" onClick={() => setSearchOpen(true)}>
              <IconSearch className="w-3.5 h-3.5 text-emerald-400" /> New Search
            </Button>
          )}

          {leads.length > 0 && (
            <Button size="sm" variant="primary" onClick={() => setShowAutoOutreach(true)}>
              <IconSend className="w-3.5 h-3.5" /> Auto WhatsApp ({autoOutreachCount})
            </Button>
          )}

          <div className="flex items-center bg-[#122c22]/90 border border-emerald-500/20 rounded-xl p-1 text-xs">
            <button
              type="button"
              className={`px-3 py-1.5 rounded-lg transition-all flex items-center gap-1.5 ${
                view === 'table' ? 'bg-[#1a4335] text-emerald-300 font-medium border border-emerald-500/40' : 'text-slate-400 hover:text-emerald-200'
              }`}
              onClick={() => setView('table')}
            >
              <IconTable className="w-3.5 h-3.5" /> Table
            </button>
            <button
              type="button"
              className={`px-3 py-1.5 rounded-lg transition-all flex items-center gap-1.5 ${
                view === 'map' ? 'bg-[#1a4335] text-emerald-300 font-medium border border-emerald-500/40' : 'text-slate-400 hover:text-emerald-200'
              }`}
              onClick={() => setView('map')}
            >
              <IconMap className="w-3.5 h-3.5" /> Map
            </button>
          </div>

          <WhatsAppConnect onStatusChange={setWaConnected} />

          <span className="text-xs text-slate-400 font-mono hidden xl:inline px-2.5 py-1 rounded-lg bg-white/[0.03] border border-white/[0.05]">
            {user?.email}
          </span>
          <Button size="sm" variant="ghost" onClick={handleLogout}>
            Logout
          </Button>
        </div>
      </header>

      {/* Main Workspace */}
      <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 space-y-4">
        {/* Discovery Panel (kept mounted via CSS so hiding doesn't cancel an active swarm) */}
        <div className={searchOpen ? 'space-y-3 animate-fade-in' : 'hidden'}>
          <DiscoveryForm
            onSearch={discover}
            loading={searchLoading}
            onCollapse={leads.length > 0 ? () => setSearchOpen(false) : null}
            onSearchSaved={() => setSearchRefreshKey(k => k + 1)}
            onSwarmComplete={async () => {
              await loadAllLeads();
              await fetchStats();
              setFilters(BLANK_FILTERS);
            }}
          />
          <SavedSearches
            onRun={params => discover(params)}
            refreshKey={searchRefreshKey}
            disabled={searchLoading}
          />
        </div>
        {!searchOpen && (
          <div className="flex flex-wrap items-center justify-between gap-3 bg-surface/90 border border-emerald-500/15 rounded-2xl px-4 py-3">
            <div className="flex items-center gap-2.5 text-xs text-slate-300">
              <IconSearch className="w-4 h-4 text-emerald-400" />
              <span>
                Showing <strong className="text-white">{leads.length}</strong>{total > leads.length ? ` of ${total}` : ''} active leads. Want leads from another region or category?
              </span>
            </div>
            <Button size="sm" variant="secondary" onClick={() => setSearchOpen(true)}>
              Search New Region
            </Button>
          </div>
        )}

        {/* Clickable KPI Filters */}
        <StatsBar
          stats={stats}
          activeFilters={filters}
          onQuickFilter={f => setFilters({ ...BLANK_FILTERS, ...f })}
        />

        {/* Live Filter Bar */}
        {leads.length > 0 && (
          <LeadFilters
            filters={filters}
            onChange={setFilters}
            onReset={() => setFilters(BLANK_FILTERS)}
            totalCount={leads.length}
            filteredCount={filteredLeads.length}
          />
        )}

        {/* Content View */}
        {view === 'map' ? (
          <MapView leads={filteredLeads} />
        ) : (
          <LeadTable
            leads={filteredLeads}
            loading={loading}
            onLeadUpdate={handleLeadUpdate}
            onStageChange={handleStageChange}
            onOpenOutreach={lead => setOutreachLead(lead)}
            onDeleteAll={removeAllLeads}
            onDeleteSelected={removeSelectedLeads}
          />
        )}
      </main>

      <OutreachModal
        open={Boolean(outreachLead)}
        onClose={() => setOutreachLead(null)}
        lead={outreachLead}
        onLeadUpdate={handleLeadUpdate}
        waConnected={waConnected}
      />

      <AutoOutreachModal
        open={showAutoOutreach}
        onClose={() => { setShowAutoOutreach(false); loadAllLeads(); fetchStats(); }}
        waConnected={waConnected}
      />
    </div>
  );
}
