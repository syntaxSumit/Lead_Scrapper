import Button from '../ui/Button.jsx';
import Spinner from '../ui/Spinner.jsx';
import { IconSparkles, IconCheck } from '../ui/Icons.jsx';

const LANGS = [
  { value: 'english', label: 'English' },
  { value: 'hinglish', label: 'Hinglish' },
  { value: 'hindi', label: 'Hindi' },
];

export default function FullAuditBanner({
  status,
  language = 'english',
  onLanguageChange,
  onStop,
  onDismiss,
  stopping = false,
  show = false,
}) {
  if (!show || !status) return null;

  const isRunning = Boolean(status.running);
  const total = status.total || 0;
  const completed = status.completed || 0;
  const pct = total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0;
  const logs = Array.isArray(status.logs) ? status.logs.slice(-8).reverse() : [];

  return (
    <section
      aria-label="Full AI Audit Progress"
      className="card-aesthetic rounded-2xl p-4 sm:p-5 border border-emerald-500/25 space-y-3.5 animate-fade-in"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-300">
            {isRunning ? <Spinner size={4} /> : <IconSparkles className="w-4 h-4" />}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-slate-100">Full AI Audit &amp; Pitch Builder</h3>
              <span
                className={`text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full border ${
                  status.error
                    ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                    : isRunning
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                      : 'bg-teal-500/15 text-teal-200 border-teal-500/30'
                }`}
              >
                {status.error ? 'Error' : isRunning ? (status.stopRequested ? 'Stopping…' : 'Running') : 'Finished'}
              </span>
            </div>
            <p className="text-xs text-slate-400">
              {isRunning && status.currentLeadName
                ? <>Currently auditing: <strong className="text-emerald-300">{status.currentLeadName}</strong></>
                : isRunning
                  ? 'Preparing audit queue…'
                  : 'Batch website audit & outreach pitch generation summary'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Pitch language"
            className="flex rounded-xl bg-[#0b1c15] border border-emerald-500/20 p-0.5"
          >
            {LANGS.map(l => {
              const active = (isRunning ? status.language || language : language) === l.value;
              return (
                <button
                  key={l.value}
                  type="button"
                  disabled={isRunning}
                  onClick={() => onLanguageChange?.(l.value)}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded-lg transition-colors disabled:opacity-60 ${
                    active
                      ? 'bg-[#1a4335] text-emerald-200 border border-emerald-500/40'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {l.label}
                </button>
              );
            })}
          </div>

          {isRunning ? (
            <Button
              type="button"
              size="sm"
              variant="danger"
              onClick={onStop}
              disabled={stopping || status.stopRequested}
            >
              {stopping || status.stopRequested ? 'Stopping…' : 'Stop Audit'}
            </Button>
          ) : (
            <Button type="button" size="sm" variant="ghost" onClick={onDismiss}>
              <IconCheck className="w-3.5 h-3.5 text-emerald-400" /> Dismiss
            </Button>
          )}
        </div>
      </div>

      {/* Progress Bar */}
      <div>
        <div className="flex items-center justify-between text-xs mb-1.5">
          <span className="text-slate-300 font-mono">
            {completed} / {total} processed
          </span>
          <span className="text-emerald-400 font-mono font-semibold">{pct}%</span>
        </div>
        <div className="h-2 bg-[#07130e] rounded-full overflow-hidden border border-emerald-500/20">
          <div
            className="h-full bg-gradient-to-r from-emerald-600 via-emerald-400 to-teal-400 rounded-full transition-all duration-300"
            style={{ width: `${pct}%` }}
          />
        </div>
      </div>

      {/* Counters */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
        <div className="bg-[#0b1c15] rounded-xl p-2.5 border border-emerald-500/15">
          <div className="text-lg font-bold font-mono text-emerald-400">{status.succeeded ?? 0}</div>
          <div className="text-[10px] uppercase tracking-wider text-slate-400">Audited</div>
        </div>
        <div className="bg-[#0b1c15] rounded-xl p-2.5 border border-emerald-500/15">
          <div className="text-lg font-bold font-mono text-teal-300">{status.pitched ?? 0}</div>
          <div className="text-[10px] uppercase tracking-wider text-slate-400">Pitches Ready</div>
        </div>
        <div className="bg-[#0b1c15] rounded-xl p-2.5 border border-emerald-500/15">
          <div className="text-lg font-bold font-mono text-rose-400">{status.failed ?? 0}</div>
          <div className="text-[10px] uppercase tracking-wider text-slate-400">Failed</div>
        </div>
        <div className="bg-[#0b1c15] rounded-xl p-2.5 border border-emerald-500/15">
          <div className="text-lg font-bold font-mono text-amber-400">{status.skipped ?? 0}</div>
          <div className="text-[10px] uppercase tracking-wider text-slate-400">Skipped</div>
        </div>
      </div>

      {status.error && (
        <div className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-xl px-3 py-2">
          {status.error}
        </div>
      )}

      {logs.length > 0 && (
        <div className="bg-[#07130e] border border-emerald-500/15 rounded-xl p-3 max-h-36 overflow-y-auto space-y-0.5">
          <p className="text-[10px] text-slate-500 uppercase tracking-wider mb-1.5 font-semibold">Recent Activity</p>
          {logs.map((log, idx) => {
            const text = typeof log === 'string' ? log : (log.msg || log.message || '');
            const level = typeof log === 'object' ? (log.type || log.level) : 'info';
            const ts = typeof log === 'object' && log.ts ? new Date(log.ts).toLocaleTimeString() : '';
            return (
              <div
                key={`${log.ts || idx}-${idx}`}
                className={`text-[11px] font-mono ${
                  level === 'success'
                    ? 'text-emerald-400'
                    : level === 'error'
                      ? 'text-rose-400'
                      : level === 'warn'
                        ? 'text-amber-400'
                        : 'text-slate-300'
                }`}
              >
                {ts && <span className="text-slate-500 mr-1.5">{ts}</span>}
                {text}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
