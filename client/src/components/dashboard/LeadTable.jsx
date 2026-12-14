import { useState, useEffect, useRef, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import Badge from '../ui/Badge.jsx';
import Button from '../ui/Button.jsx';
import Spinner from '../ui/Spinner.jsx';
import {
  IconMapPin,
  IconSparkles,
  IconWhatsApp,
  IconMail,
  IconSend,
  IconTrash,
  IconDownload,
  IconTarget,
  IconExternalLink,
} from '../ui/Icons.jsx';
import { scoreBg, statusBg, waLink, sourceMeta, safeHttpUrl } from '../../utils/format.js';
import { exportCSV } from '../../utils/csv.js';
import { analyzeLead } from '../../api/analyze.js';
import toast from 'react-hot-toast';

function SortableTh({ k, sortKey, sortDir, onSort, children }) {
  const ariaSort = sortKey === k ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none';
  return (
    <th
      aria-sort={ariaSort}
      className="px-3.5 py-3 text-left text-xs font-semibold text-slate-300 uppercase tracking-wider cursor-pointer hover:text-emerald-300 select-none whitespace-nowrap"
      onClick={() => onSort(k)}
    >
      <button type="button" className="inline-flex items-center gap-1 uppercase tracking-wider font-semibold focus:outline-none focus-visible:underline">
        <span>{children}</span>
        <span>{sortKey === k ? (sortDir === 'asc' ? '↑' : '↓') : ''}</span>
      </button>
    </th>
  );
}

const PIPELINE_OPTIONS = ['NEW', 'CONTACTED', 'REPLIED', 'MEETING', 'WON', 'LOST'];

const STAGE_STYLE = {
  NEW:       'bg-[#0b1c15] text-slate-200 border-emerald-500/20',
  CONTACTED: 'bg-teal-950/60 text-teal-200 border-teal-500/40',
  REPLIED:   'bg-cyan-950/60 text-cyan-200 border-cyan-500/40',
  MEETING:   'bg-amber-950/60 text-amber-200 border-amber-500/40',
  WON:       'bg-emerald-950/70 text-emerald-200 border-emerald-500/50',
  LOST:      'bg-rose-950/60 text-rose-200 border-rose-500/40',
};

const AUDIT_LANGS = [
  { value: 'english', label: 'English' },
  { value: 'hinglish', label: 'Hinglish' },
  { value: 'hindi', label: 'Hindi' },
];

export default function LeadTable({
  leads,
  loading,
  onLeadUpdate,
  onStageChange,
  onOpenOutreach,
  onDeleteAll,
  onDeleteSelected,
  isFiltered = false,
  totalLeadsCount = 0,
  onFullAudit,
  fullAuditStatus,
  onStopFullAudit,
  auditLanguage = 'english',
  onAuditLanguageChange,
  senderName = '',
}) {
  const navigate = useNavigate();
  const mountedRef = useRef(true);
  const [selected, setSelected]       = useState(new Set());
  const [analyzingIds, setAnalyzingIds] = useState(new Set());
  const [isDeleting, setIsDeleting]   = useState(false);
  const [sortKey, setSortKey]         = useState('leadScore');
  const [sortDir, setSortDir]         = useState('desc');

  const fullAuditRunning = Boolean(fullAuditStatus?.running);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // Prune stale selected IDs whenever leads list changes (filters/delete/search)
  const visibleIds = useMemo(() => new Set(leads.map(l => l._id)), [leads]);
  useEffect(() => {
    setSelected(prev => {
      if (prev.size === 0) return prev;
      const next = new Set([...prev].filter(id => visibleIds.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [visibleIds]);

  const toggle = id => setSelected(s => {
    const n = new Set(s);
    n.has(id) ? n.delete(id) : n.add(id);
    return n;
  });

  const toggleAll = () =>
    setSelected(selected.size === leads.length ? new Set() : new Set(leads.map(l => l._id)));

  const sort = key => {
    if (sortKey === key) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSortKey(key); setSortDir('desc'); }
  };

  const sorted = useMemo(() => [...leads].sort((a, b) => {
    const av = a[sortKey];
    const bv = b[sortKey];
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    let cmp;
    if (typeof av === 'string' || typeof bv === 'string') {
      cmp = String(av).localeCompare(String(bv), undefined, { sensitivity: 'base' });
    } else {
      cmp = av === bv ? 0 : av > bv ? 1 : -1;
    }
    return sortDir === 'asc' ? cmp : -cmp;
  }), [leads, sortKey, sortDir]);

  async function handleClearList() {
    if (leads.length === 0 || fullAuditRunning) return;

    if (isFiltered && onDeleteSelected) {
      const count = leads.length;
      const confirmed = window.confirm(
        `Are you sure you want to delete ONLY the ${count} filtered lead${count > 1 ? 's' : ''}? Other leads will remain untouched.`
      );
      if (!confirmed) return;

      setIsDeleting(true);
      try {
        await onDeleteSelected(leads.map(l => l._id));
        setSelected(new Set());
      } finally {
        if (mountedRef.current) setIsDeleting(false);
      }
      return;
    }

    if (!onDeleteAll) return;
    const count = totalLeadsCount || leads.length;
    const confirmed = window.confirm(
      `Are you sure you want to delete ALL ${count} lead${count > 1 ? 's' : ''}? This cannot be undone.`
    );
    if (!confirmed) return;

    setIsDeleting(true);
    try {
      await onDeleteAll();
      setSelected(new Set());
    } finally {
      if (mountedRef.current) setIsDeleting(false);
    }
  }

  async function handleDeleteSelected() {
    if (!onDeleteSelected || selected.size === 0 || fullAuditRunning) return;
    const count = selected.size;
    const confirmed = window.confirm(
      `Are you sure you want to delete ${count} selected lead${count > 1 ? 's' : ''}?`
    );
    if (!confirmed) return;

    setIsDeleting(true);
    try {
      await onDeleteSelected(Array.from(selected));
      setSelected(new Set());
    } finally {
      if (mountedRef.current) setIsDeleting(false);
    }
  }

  function handleFullAuditClick() {
    if (!onFullAudit || leads.length === 0 || isDeleting || fullAuditRunning) return;

    const allAudited = leads.every(
      l => l.analysis?.analyzedAt && !l.analysis?.error && l.pitchPlaybook?.firstMessage
    );

    if (allAudited) {
      const confirmed = window.confirm(
        `All ${leads.length} visible lead${leads.length > 1 ? 's' : ''} already have a completed audit and pitch. Re-audit all of them?`
      );
      if (!confirmed) return;
    }

    onFullAudit({
      language: auditLanguage,
      skipAudited: !allAudited,
      leadIds: isFiltered ? leads.map(l => l._id) : undefined,
    });
  }

  async function handleAnalyze(e, id) {
    e.stopPropagation();
    setAnalyzingIds(prev => new Set(prev).add(id));
    try {
      const { data } = await analyzeLead(id, auditLanguage, senderName || undefined);
      if (!mountedRef.current) return;
      onLeadUpdate?.(data);

      if (data?.analysis?.error) {
        toast.error(`Audit incomplete: ${data.analysis.error}`);
      } else if (data?.pitchPlaybook?.firstMessage) {
        const langLabel = auditLanguage.charAt(0).toUpperCase() + auditLanguage.slice(1);
        toast.success(`Audit & ${langLabel} Pitch ready!`);
      } else {
        toast.success('Website audit complete (pitch unavailable)');
      }
      navigate(`/leads/${id}`);
    } catch (err) {
      if (mountedRef.current) toast.error(err.response?.data?.error || 'Analysis failed');
    } finally {
      if (mountedRef.current) {
        setAnalyzingIds(prev => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    }
  }

  if (loading) return (
    <div className="flex justify-center py-16"><Spinner size={8} /></div>
  );

  return (
    <div>
      {/* Bulk Action Bar */}
      {(selected.size > 0 || leads.length > 0 || fullAuditRunning) && (
        <div className="flex flex-wrap items-center justify-between gap-3 mb-3 px-1">
          <div className="flex flex-wrap items-center gap-2">
            {selected.size > 0 ? (
              <>
                <span className="text-xs text-emerald-200 font-medium px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/30">
                  {selected.size} selected
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => exportCSV(leads.filter(l => selected.has(l._id)))}
                >
                  <IconDownload className="w-3.5 h-3.5" /> Export CSV
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={handleDeleteSelected}
                  disabled={isDeleting || fullAuditRunning}
                >
                  <IconTrash className="w-3.5 h-3.5" /> Delete ({selected.size})
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
                  Clear
                </Button>
              </>
            ) : leads.length > 0 ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => exportCSV(leads)}
                className="!py-1.5 text-xs"
              >
                <IconDownload className="w-3.5 h-3.5" /> Export All ({leads.length})
              </Button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onFullAudit && (leads.length > 0 || fullAuditRunning) && (
              <div className="flex items-center gap-1.5">
                {!fullAuditRunning && onAuditLanguageChange && (
                  <select
                    value={auditLanguage}
                    onChange={e => onAuditLanguageChange(e.target.value)}
                    aria-label="Full Audit pitch language"
                    className="bg-[#0b1c15] text-slate-200 border border-emerald-500/20 rounded-xl px-2.5 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                  >
                    {AUDIT_LANGS.map(l => (
                      <option key={l.value} value={l.value} className="bg-[#0b1f17] text-slate-100">
                        {l.label}
                      </option>
                    ))}
                  </select>
                )}

                <Button
                  size="sm"
                  variant="primary"
                  onClick={handleFullAuditClick}
                  disabled={leads.length === 0 || isDeleting || fullAuditRunning}
                  className="!py-1.5 text-xs"
                  title={isFiltered ? `Audit & build pitches for ${leads.length} filtered leads` : 'Audit & build pitches for all leads'}
                >
                  {fullAuditRunning ? (
                    <>
                      <Spinner size={3} className="text-white" />
                      <span>Auditing ({fullAuditStatus?.completed ?? 0}/{fullAuditStatus?.total ?? 0})</span>
                    </>
                  ) : (
                    <>
                      <IconSparkles className="w-3.5 h-3.5" />
                      <span>Full Audit{isFiltered ? ` (${leads.length})` : ''}</span>
                    </>
                  )}
                </Button>

                {fullAuditRunning && onStopFullAudit && (
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={onStopFullAudit}
                    disabled={Boolean(fullAuditStatus?.stopRequested)}
                    className="!py-1.5 text-xs"
                  >
                    {fullAuditStatus?.stopRequested ? 'Stopping…' : 'Stop'}
                  </Button>
                )}
              </div>
            )}

            {leads.length > 0 && (onDeleteAll || (isFiltered && onDeleteSelected)) && (
              <Button
                size="sm"
                variant="danger"
                onClick={handleClearList}
                disabled={isDeleting || fullAuditRunning}
                className="!py-1.5 text-xs"
                title={isFiltered ? `Delete only the ${leads.length} filtered leads` : 'Delete all leads'}
              >
                <IconTrash className="w-3.5 h-3.5" />
                <span>{isFiltered ? `Clear List (${leads.length})` : 'Clear List'}</span>
              </Button>
            )}
          </div>
        </div>
      )}

      <div className="overflow-x-auto card-aesthetic rounded-2xl border border-emerald-500/15 shadow-xl">
        <table className="w-full text-sm">
          <thead className="bg-[#0b1f17]/90 border-b border-emerald-500/15 sticky top-0 z-10 backdrop-blur-md">
            <tr>
              <th className="px-3.5 py-3 w-8">
                <input
                  type="checkbox"
                  checked={selected.size === leads.length && leads.length > 0}
                  onChange={toggleAll}
                  className="accent-emerald-500 w-3.5 h-3.5 cursor-pointer rounded"
                  aria-label="Select all"
                />
              </th>
              <SortableTh k="name" sortKey={sortKey} sortDir={sortDir} onSort={sort}>Business &amp; Contact</SortableTh>
              <SortableTh k="websiteStatus" sortKey={sortKey} sortDir={sortDir} onSort={sort}>Website</SortableTh>
              <SortableTh k="leadScore" sortKey={sortKey} sortDir={sortDir} onSort={sort}>Score</SortableTh>
              <SortableTh k="rating" sortKey={sortKey} sortDir={sortDir} onSort={sort}>Rating</SortableTh>
              <SortableTh k="pipelineStatus" sortKey={sortKey} sortDir={sortDir} onSort={sort}>Stage</SortableTh>
              <th className="px-3.5 py-3 text-xs font-semibold text-slate-300 uppercase tracking-wider">Reach Out</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-emerald-500/[0.07]">
            {sorted.length === 0 && (
              <tr>
                <td colSpan={7} className="text-center py-16 text-slate-400 text-sm">
                  <div className="flex flex-col items-center justify-center gap-2.5">
                    <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400">
                      <IconTarget className="w-6 h-6" />
                    </div>
                    <span className="font-medium text-slate-200">No matching leads</span>
                    <span className="text-xs text-slate-500 max-w-sm">
                      Search a country, state, or city above — or reset your active filters.
                    </span>
                  </div>
                </td>
              </tr>
            )}
            {sorted.map(lead => {
              const safeWebsiteUrl = safeHttpUrl(lead.websiteUrl);
              const safeSourceUrl = safeHttpUrl(lead.sourceUrl) || safeHttpUrl(lead.mapsUrl);
              const fallbackMapsUrl =
                Number.isFinite(lead.lat) && Number.isFinite(lead.lng)
                  ? `https://www.google.com/maps/search/?api=1&query=${lead.lat},${lead.lng}`
                  : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
                      lead.name + ' ' + (lead.address || '')
                    )}`;
              const externalHref = safeSourceUrl || fallbackMapsUrl;
              const rawWa = lead.phone ? waLink(lead.phone, lead.outreach?.whatsapp || '') : '#';
              const isRowAnalyzing = analyzingIds.has(lead._id);
              const hasValidAudit = Boolean(lead.analysis?.analyzedAt && !lead.analysis?.error && lead.analysis?.overallScore != null);
              const hasAuditError = Boolean(lead.analysis?.error);
              const hasPitchReady = Boolean(lead.pitchPlaybook?.firstMessage);

              return (
              <tr
                key={lead._id}
                className="hover:bg-emerald-500/[0.05] cursor-pointer transition-colors group"
                onClick={() => navigate(`/leads/${lead._id}`)}
              >
                <td className="px-3.5 py-3.5" onClick={e => e.stopPropagation()}>
                  <input
                    type="checkbox"
                    checked={selected.has(lead._id)}
                    onChange={() => toggle(lead._id)}
                    className="accent-emerald-500 w-3.5 h-3.5 cursor-pointer rounded"
                    aria-label={`Select ${lead.name}`}
                  />
                </td>

                <td className="px-3.5 py-3.5 min-w-[220px]">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-slate-100 truncate max-w-[210px] group-hover:text-emerald-300 transition-colors">
                      {lead.name}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 mt-1">
                    <Badge className={`${sourceMeta(lead.source).badge} !text-[10px] !px-1.5 !py-0`}>
                      {sourceMeta(lead.source).label}
                    </Badge>
                    <span className="text-[11px] text-slate-400 truncate max-w-[180px] capitalize">
                      {[lead.category, lead.country].filter(Boolean).join(' • ') || 'Local Business'}
                    </span>
                  </div>
                  {lead.intentSignal && (
                    <div className="text-[11px] text-amber-300/85 truncate max-w-[260px] mt-1" title={lead.intentSignal}>
                      {lead.intentSignal}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 mt-1">
                    {lead.phone && (
                      <a
                        href={`tel:${lead.phone}`}
                        className="text-xs text-slate-300 hover:text-emerald-300 transition-colors font-mono"
                        onClick={e => e.stopPropagation()}
                      >
                        {lead.phone}
                      </a>
                    )}
                    {lead.email && (
                      <a
                        href={`mailto:${lead.email}`}
                        className="text-[11px] text-emerald-300/90 hover:text-emerald-200 transition-colors inline-flex items-center gap-1 truncate max-w-[190px]"
                        onClick={e => e.stopPropagation()}
                        title={lead.email}
                      >
                        <IconMail className="w-3 h-3 shrink-0" />
                        <span className="truncate">{lead.email}</span>
                      </a>
                    )}
                  </div>
                </td>

                <td className="px-3.5 py-3.5 whitespace-nowrap">
                  <div className="flex flex-col items-start gap-1">
                    <Badge className={statusBg(lead.websiteStatus)}>
                      {lead.websiteStatus?.replace('_', ' ')}
                    </Badge>
                    {safeWebsiteUrl && (
                      <a
                        href={safeWebsiteUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={e => e.stopPropagation()}
                        className="text-[11px] text-slate-400 hover:text-emerald-300 inline-flex items-center gap-1 max-w-[140px] truncate"
                        title={safeWebsiteUrl}
                      >
                        <span className="truncate">{safeWebsiteUrl.replace(/^https?:\/\/(www\.)?/, '')}</span>
                        <IconExternalLink className="w-2.5 h-2.5 shrink-0" />
                      </a>
                    )}
                  </div>
                </td>

                <td className="px-3.5 py-3.5 whitespace-nowrap">
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-bold text-sm tracking-tight text-slate-100">{lead.leadScore}</span>
                    <Badge className={scoreBg(lead.scoreLabel)}>{lead.scoreLabel}</Badge>
                  </div>
                  {(hasValidAudit || hasAuditError || hasPitchReady) && (
                    <div className="flex flex-wrap items-center gap-1 mt-1">
                      {hasValidAudit && (
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/25">
                          Audit {lead.analysis.overallScore}/100
                        </span>
                      )}
                      {hasAuditError && (
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-300 border border-rose-500/25" title={lead.analysis.error}>
                          Audit err
                        </span>
                      )}
                      {hasPitchReady && (
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-teal-500/15 text-teal-200 border border-teal-500/35">
                          Pitch Ready
                        </span>
                      )}
                    </div>
                  )}
                </td>

                <td className="px-3.5 py-3.5 text-slate-300 text-xs font-medium whitespace-nowrap">
                  {lead.rating ? (
                    <span className="inline-flex items-center gap-1">
                      <span className="text-amber-400">★</span> {lead.rating}
                      <span className="text-slate-500 font-mono">({lead.reviewCount || 0})</span>
                    </span>
                  ) : '—'}
                </td>

                <td className="px-3.5 py-3.5 whitespace-nowrap" onClick={e => e.stopPropagation()}>
                  <select
                    value={lead.pipelineStatus || 'NEW'}
                    onChange={e => onStageChange?.(lead._id, e.target.value)}
                    aria-label={`Stage for ${lead.name}`}
                    className={`text-[11px] font-semibold uppercase tracking-wide px-2 py-1.5 rounded-lg border cursor-pointer focus:outline-none focus:ring-2 focus:ring-emerald-500/40 ${
                      STAGE_STYLE[lead.pipelineStatus] || STAGE_STYLE.NEW
                    }`}
                  >
                    {PIPELINE_OPTIONS.map(st => (
                      <option key={st} value={st} className="bg-[#0b1f17] text-slate-100">
                        {st}
                      </option>
                    ))}
                  </select>
                </td>

                <td className="px-3.5 py-3.5 whitespace-nowrap" onClick={e => e.stopPropagation()}>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => onOpenOutreach?.(lead)}
                      className="!px-2.5 !py-1.5 text-xs"
                      title="Reach out via WhatsApp or Email"
                    >
                      <IconSend className="w-3.5 h-3.5" /> Reach Out
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={e => handleAnalyze(e, lead._id)}
                      disabled={isRowAnalyzing}
                      aria-label={hasPitchReady ? 'Re-run AI audit' : 'Run AI audit'}
                      title={hasPitchReady ? 'Re-run AI Audit & Pitch (click row to view pitch)' : 'AI Audit & Pitch Playbook'}
                      className="!px-2.5 !py-1.5"
                    >
                      {isRowAnalyzing ? <Spinner size={3} /> : <><IconSparkles className="w-3.5 h-3.5 text-emerald-400" /> {hasPitchReady ? 'Re-Audit' : 'Audit'}</>}
                    </Button>
                    {rawWa !== '#' && (
                      <a
                        href={rawWa}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="p-2 rounded-xl border border-emerald-500/25 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 transition-all inline-flex items-center justify-center"
                        title="Quick WhatsApp Chat"
                        aria-label={`WhatsApp ${lead.name}`}
                      >
                        <IconWhatsApp className="w-3.5 h-3.5" />
                      </a>
                    )}
                    <a
                      href={externalHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="p-2 rounded-xl border border-emerald-500/15 hover:border-emerald-400/40 hover:bg-emerald-500/10 text-slate-300 hover:text-emerald-300 transition-all inline-flex items-center justify-center"
                      title={`View on ${sourceMeta(lead.source).label}`}
                      aria-label={`Open ${lead.name} on ${sourceMeta(lead.source).label}`}
                    >
                      {lead.source && lead.source !== 'google_maps'
                        ? <IconExternalLink className="w-3.5 h-3.5" />
                        : <IconMapPin className="w-3.5 h-3.5" />}
                    </a>
                  </div>
                </td>
              </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
