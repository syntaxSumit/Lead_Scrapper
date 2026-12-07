import Card from '../ui/Card.jsx';
import {
  IconBuilding,
  IconBan,
  IconFlame,
  IconSend,
  IconMessageSquare,
  IconTrophy,
} from '../ui/Icons.jsx';

const statDefs = [
  { key: 'total',     label: 'All Leads',  filter: {},                            Icon: IconBuilding,      color: 'text-slate-100',   bg: 'bg-emerald-500/10 border-emerald-500/20 text-emerald-400' },
  { key: 'noWebsite', label: 'No Website', filter: { websiteStatus: 'NO_WEBSITE' }, Icon: IconBan,           color: 'text-rose-400',    bg: 'bg-rose-500/10 border-rose-500/20 text-rose-400' },
  { key: 'hot',       label: 'Hot Leads',  filter: { scoreLabel: 'HOT' },         Icon: IconFlame,         color: 'text-emerald-400', bg: 'bg-emerald-500/10 border-emerald-500/20 text-emerald-400' },
  { key: 'contacted', label: 'Contacted',  filter: { pipelineStatus: 'CONTACTED' }, Icon: IconSend,        color: 'text-teal-400',    bg: 'bg-teal-500/10 border-teal-500/20 text-teal-400' },
  { key: 'replied',   label: 'Replied',    filter: { pipelineStatus: 'REPLIED' }, Icon: IconMessageSquare, color: 'text-cyan-400',    bg: 'bg-cyan-500/10 border-cyan-500/20 text-cyan-400' },
  { key: 'won',       label: 'Won Deals',  filter: { pipelineStatus: 'WON' },     Icon: IconTrophy,        color: 'text-amber-400',   bg: 'bg-amber-500/10 border-amber-500/20 text-amber-400' },
];

export default function StatsBar({ stats, activeFilters = {}, onQuickFilter }) {
  if (!stats) return null;

  const isActive = (filter) => {
    const keys = Object.keys(filter);
    if (keys.length === 0) {
      return !activeFilters.source && !activeFilters.websiteStatus && !activeFilters.scoreLabel && !activeFilters.pipelineStatus && !activeFilters.hasEmail && !activeFilters.search;
    }
    return keys.every(k => activeFilters[k] === filter[k]);
  };

  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
      {statDefs.map(({ key, label, filter, Icon, color, bg }) => {
        const active = onQuickFilter && isActive(filter);
        return (
          <button
            key={key}
            type="button"
            onClick={() => onQuickFilter?.(filter)}
            className="text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 rounded-2xl"
          >
            <Card
              hover
              className={`p-3.5 relative overflow-hidden transition-all ${
                active ? 'ring-1 ring-emerald-400/60 border-emerald-400/50 bg-[#122e23]' : ''
              }`}
            >
              <div className="flex items-center justify-between mb-2">
                <span className="text-[11px] font-medium text-slate-400 uppercase tracking-wider">{label}</span>
                <div className={`w-6 h-6 rounded-lg flex items-center justify-center border ${bg}`}>
                  <Icon className="w-3.5 h-3.5" />
                </div>
              </div>
              <div className={`text-xl font-bold font-mono tracking-tight ${color}`}>
                {stats[key] ?? 0}
              </div>
            </Card>
          </button>
        );
      })}
    </div>
  );
}
