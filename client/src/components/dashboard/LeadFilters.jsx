import Input from '../ui/Input.jsx';
import Select from '../ui/Select.jsx';
import Button from '../ui/Button.jsx';
import { IconSearch } from '../ui/Icons.jsx';

const WEBSITE_STATUSES = [
  { value: '', label: 'All Websites' },
  { value: 'NO_WEBSITE',  label: 'No Website'  },
  { value: 'SOCIAL_ONLY', label: 'Social Only' },
  { value: 'BROKEN',      label: 'Broken Link' },
  { value: 'HAS_WEBSITE', label: 'Has Website' },
];

const SCORE_LABELS = [
  { value: '', label: 'All Scores' },
  { value: 'HOT',  label: 'Hot (70+)'  },
  { value: 'WARM', label: 'Warm (40+)' },
  { value: 'COLD', label: 'Cold' },
];

const SOURCE_OPTIONS = [
  { value: '', label: 'All Platforms' },
  { value: 'google_maps',   label: 'Google Maps' },
  { value: 'openstreetmap', label: 'OpenStreetMap' },
  { value: 'web_social',    label: 'Web & Social' },
  { value: 'reddit',        label: 'Reddit Intent' },
];

const PIPELINE = [
  { value: '', label: 'All Stages' },
  ...['NEW', 'CONTACTED', 'REPLIED', 'MEETING', 'WON', 'LOST'].map(v => ({ value: v, label: v })),
];

const QUICK_CHIPS = [
  {
    label: 'All',
    match: f => !f.source && !f.scoreLabel && !f.websiteStatus && !f.pipelineStatus && !f.hasEmail,
    apply: { source: '', scoreLabel: '', websiteStatus: '', pipelineStatus: '', hasEmail: false },
  },
  {
    label: 'Hot Leads',
    match: f => f.scoreLabel === 'HOT' && !f.source && !f.websiteStatus && !f.pipelineStatus && !f.hasEmail,
    apply: { source: '', scoreLabel: 'HOT', websiteStatus: '', pipelineStatus: '', hasEmail: false },
  },
  {
    label: 'No Website',
    match: f => f.websiteStatus === 'NO_WEBSITE' && !f.source && !f.scoreLabel && !f.pipelineStatus && !f.hasEmail,
    apply: { source: '', websiteStatus: 'NO_WEBSITE', scoreLabel: '', pipelineStatus: '', hasEmail: false },
  },
  {
    label: 'Reddit Intent',
    match: f => f.source === 'reddit' && !f.websiteStatus && !f.scoreLabel && !f.pipelineStatus && !f.hasEmail,
    apply: { source: 'reddit', websiteStatus: '', scoreLabel: '', pipelineStatus: '', hasEmail: false },
  },
  {
    label: 'Has Email',
    match: f => Boolean(f.hasEmail) && !f.source && !f.websiteStatus && !f.scoreLabel && !f.pipelineStatus,
    apply: { source: '', hasEmail: true, websiteStatus: '', scoreLabel: '', pipelineStatus: '' },
  },
  {
    label: 'New Only',
    match: f => f.pipelineStatus === 'NEW' && !f.source && !f.websiteStatus && !f.scoreLabel && !f.hasEmail,
    apply: { source: '', pipelineStatus: 'NEW', websiteStatus: '', scoreLabel: '', hasEmail: false },
  },
];

export default function LeadFilters({ filters, onChange, onReset, totalCount, filteredCount }) {
  const set = k => e => onChange({ ...filters, [k]: e.target.value });
  const hasActive = Boolean(
    filters.search || filters.source || filters.websiteStatus || filters.scoreLabel || filters.pipelineStatus || filters.hasEmail
  );

  return (
    <div className="card-aesthetic rounded-2xl p-4 border border-emerald-500/15 space-y-3">
      {/* Top row: Quick filter pills + counts */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {QUICK_CHIPS.map(chip => {
            const active = chip.match(filters);
            return (
              <button
                key={chip.label}
                type="button"
                onClick={() => onChange({ ...filters, ...chip.apply })}
                className={`px-3 py-1.5 rounded-xl text-xs font-medium transition-all border ${
                  active
                    ? 'bg-[#1a4335] text-emerald-200 border-emerald-500/50 shadow-sm'
                    : 'bg-[#0b1c15] text-slate-400 border-emerald-500/15 hover:text-slate-200 hover:border-emerald-500/30'
                }`}
              >
                {chip.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2.5 text-xs text-slate-400 font-mono">
          <span>
            Showing <strong className="text-slate-200">{filteredCount}</strong> of {totalCount}
          </span>
          {hasActive && (
            <Button size="sm" variant="ghost" onClick={onReset} className="!py-1 !px-2 text-xs text-amber-300 hover:text-amber-200">
              Reset
            </Button>
          )}
        </div>
      </div>

      {/* Bottom row: Instant live inputs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
        <div className="relative">
          <IconSearch className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <Input
            placeholder="Search business, city, phone, email…"
            value={filters.search}
            onChange={set('search')}
            className="pl-8 !py-2 text-xs"
            aria-label="Search leads"
          />
        </div>
        <Select options={SOURCE_OPTIONS}   value={filters.source || ''}  onChange={set('source')}         className="!py-2 text-xs" aria-label="Filter by platform" />
        <Select options={WEBSITE_STATUSES} value={filters.websiteStatus} onChange={set('websiteStatus')}  className="!py-2 text-xs" aria-label="Filter by website status" />
        <Select options={SCORE_LABELS}     value={filters.scoreLabel}    onChange={set('scoreLabel')}     className="!py-2 text-xs" aria-label="Filter by score" />
        <Select options={PIPELINE}         value={filters.pipelineStatus} onChange={set('pipelineStatus')} className="!py-2 text-xs" aria-label="Filter by pipeline stage" />
      </div>
    </div>
  );
}
