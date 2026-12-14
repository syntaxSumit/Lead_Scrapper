import { useEffect, useState, useMemo, useCallback } from 'react';
import StatsBar from '../components/dashboard/StatsBar.jsx';
import LeadTable from '../components/dashboard/LeadTable.jsx';
import LeadFilters from '../components/dashboard/LeadFilters.jsx';
import FullAuditBanner from '../components/dashboard/FullAuditBanner.jsx';
import MapView from '../components/dashboard/MapView.jsx';
import SavedSearches from '../components/dashboard/SavedSearches.jsx';
import DiscoveryForm from '../components/discovery/DiscoveryForm.jsx';
import OutreachModal from '../components/outreach/OutreachModal.jsx';
import AutoOutreachModal from '../components/outreach/AutoOutreachModal.jsx';
import WhatsAppConnect from '../components/whatsapp/WhatsAppConnect.jsx';
import SenderNameModal from '../components/auth/SenderNameModal.jsx';
import Button from '../components/ui/Button.jsx';
import Spinner from '../components/ui/Spinner.jsx';
import { IconTarget, IconTable, IconMap, IconSearch, IconSend } from '../components/ui/Icons.jsx';
import { useLeads } from '../hooks/useLeads.js';
import { useDiscovery } from '../hooks/useDiscovery.js';
import { useAuth } from '../hooks/useAuth.js';
import { useFullAudit } from '../hooks/useFullAudit.js';
import useStore, { BLANK_FILTERS } from '../store/index.js';

export default function Dashboard() {
  const {
    leads,
    stats,
    total,
    loading,
    loadingMore,
    fetchLeads,
    loadMoreLeads,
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
  const waConnected = useStore(s => s.waConnected);
  const setWaConnected = useStore(s => s.setWaConnected);
  const searchOpen = useStore(s => s.searchOpen);
  const setSearchOpen = useStore(s => s.setSearchOpen);
  const filters = useStore(s => s.filters);
  const setFilters = useStore(s => s.setFilters);
  const resetFilters = useStore(s => s.resetFilters);

  const [outreachLead, setOutreachLead] = useState(null);
  const [showAutoOutreach, setShowAutoOutreach] = useState(false);
  const [showSenderModal, setShowSenderModal] = useState(false);
  const [searchRefreshKey, setSearchRefreshKey] = useState(0);

  const loadAllLeads = useCallback(() => fetchLeads({ limit: 200 }), [fetchLeads]);

  const refreshWorkspace = useCallback(async () => {
    await Promise.all([loadAllLeads(), fetchStats()]);
  }, [loadAllLeads, fetchStats]);

  const fullAudit = useFullAudit({ onRefresh: refreshWorkspace });

  const { discover, loading: searchLoading } = useDiscovery(async (found) => {
    await loadAllLeads();
    await fetchStats();
    resetFilters();
    if (found?.length > 0) setSearchOpen(false);
  });

  useEffect(() => {
    fetchLeads({ limit: 200 });
    fetchStats();
  }, [fetchLeads, fetchStats]);

  const filteredLeads = useMemo(() => {
    const q = (filters.search || '').trim().toLowerCase();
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

  const senderName = (user?.senderName || user?.name || '').trim();
  const isFiltered = Boolean(
    (filters.search || '').trim() ||
    filters.source ||
    filters.websiteStatus ||
    filters.scoreLabel ||
    filters.pipelineStatus ||
    filters.hasEmail
  );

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

          <button
            type="button"
            onClick={() => setShowSenderModal(true)}
            title={user?.email ? `Signed in as ${user.email} — edit outreach sender name` : 'Set outreach sender name'}
            className={`inline-flex items-center gap-2 text-xs px-2.5 py-1.5 rounded-xl border transition-colors ${
              user?.senderNameConfirmed && senderName
                ? 'bg-emerald-500/10 hover:bg-emerald-500/15 text-emerald-200 border-emerald-500/25'
                : 'bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 border-amber-500/35'
            }`}
          >
            <span className="font-medium">Sender: {senderName || 'Set Name'}</span>
            {user?.email && (
              <span className="text-[11px] text-slate-400 font-mono hidden xl:inline border-l border-white/10 pl-2">
                {user.email}
              </span>
            )}
          </button>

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
              resetFilters();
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
            onReset={resetFilters}
            totalCount={leads.length}
            filteredCount={filteredLeads.length}
          />
        )}

        {/* Full Audit Live Banner */}
        <FullAuditBanner
          status={fullAudit.status}
          language={fullAudit.language}
          onLanguageChange={fullAudit.setLanguage}
          onStop={fullAudit.stop}
          onDismiss={fullAudit.dismiss}
          stopping={fullAudit.stopping}
          show={fullAudit.showBanner}
        />

        {/* Pagination / Load Remaining Leads Bar when DB exceeds loaded page count */}
        {total > leads.length && (
          <div className="flex flex-wrap items-center justify-between gap-3 bg-[#0b1c15] border border-amber-500/25 rounded-2xl px-4 py-2.5 text-xs">
            <span className="text-slate-300">
              Loaded <strong className="text-white font-mono">{leads.length}</strong> of{' '}
              <strong className="text-emerald-300 font-mono">{total}</strong> leads. Load more so filters, map, and exports see everything.
            </span>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                disabled={loadingMore}
                onClick={() => loadMoreLeads(false)}
              >
                {loadingMore ? <Spinner size={3} /> : 'Load Next 200'}
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={loadingMore}
                onClick={() => loadMoreLeads(true)}
              >
                {loadingMore ? <><Spinner size={3} className="text-white" /> Loading…</> : `Load All (${total})`}
              </Button>
            </div>
          </div>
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
            isFiltered={isFiltered}
            totalLeadsCount={total || leads.length}
            onFullAudit={payload => fullAudit.start({ ...payload, senderName: senderName || undefined })}
            fullAuditStatus={fullAudit.status}
            onStopFullAudit={fullAudit.stop}
            auditLanguage={fullAudit.language}
            onAuditLanguageChange={fullAudit.setLanguage}
            senderName={senderName}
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

      <SenderNameModal
        open={showSenderModal}
        onClose={() => setShowSenderModal(false)}
        user={user}
      />
    </div>
  );
}
