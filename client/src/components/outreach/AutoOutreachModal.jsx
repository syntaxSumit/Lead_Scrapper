import { useState, useEffect, useRef, useCallback, useId } from 'react';
import toast from 'react-hot-toast';
import Modal from '../ui/Modal.jsx';
import Button from '../ui/Button.jsx';
import Select from '../ui/Select.jsx';
import Spinner from '../ui/Spinner.jsx';
import SenderNameModal from '../auth/SenderNameModal.jsx';
import useStore from '../../store/index.js';
import { startCampaign, getCampaignStatus, stopCampaign } from '../../api/whatsapp.js';

const LANGUAGES = [
  { value: 'english', label: 'English (Global & Professional)' },
  { value: 'hinglish', label: 'Hinglish (Casual Mix)' },
  { value: 'hindi', label: 'Hindi (Formal)' },
];

const TARGET_OPTIONS = [
  { key: 'NO_WEBSITE', label: 'No Website', emoji: '🚫' },
  { key: 'BROKEN', label: 'Broken Website', emoji: '💥' },
  { key: 'SOCIAL_ONLY', label: 'Social Media Only', emoji: '📱' },
];

function clampInt(raw, min, max, fallback) {
  const parsed = parseInt(raw, 10);
  if (Number.isNaN(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export default function AutoOutreachModal({ open, onClose, waConnected }) {
  const minDelayId = useId();
  const maxDelayId = useId();
  const maxCountId = useId();

  const user = useStore(s => s.user);
  const storeWaConnected = useStore(s => s.waConnected);
  const effectiveWaConnected = Boolean(waConnected || storeWaConnected);
  const senderName = (user?.senderName || user?.name || '').trim();
  const isSenderConfirmed = Boolean(user?.senderNameConfirmed && senderName);

  const [language, setLanguage] = useState('english');
  const [delayMin, setDelayMin] = useState('30');
  const [delayMax, setDelayMax] = useState('55');
  const [maxCount, setMaxCount] = useState('30');
  const [targets, setTargets] = useState(['NO_WEBSITE', 'BROKEN']);
  const [status, setStatus] = useState(null);
  const [starting, setStarting] = useState(false);
  const [showSenderEdit, setShowSenderEdit] = useState(false);

  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  function toggleTarget(key) {
    setTargets(prev =>
      prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]
    );
  }

  const pollStatus = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const { data } = await getCampaignStatus();
      if (mountedRef.current) setStatus(data);
    } catch {
      /* silent */
    } finally {
      inFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    pollStatus();
    if (!status?.running) return undefined;
    const timer = setInterval(pollStatus, 3000);
    return () => clearInterval(timer);
  }, [open, status?.running, pollStatus]);

  function normalizeNumericFields() {
    const safeMin = clampInt(delayMin, 15, 300, 30);
    const safeMax = clampInt(delayMax, safeMin, 600, Math.max(safeMin, 55));
    const safeCount = clampInt(maxCount, 1, 50, 30);
    setDelayMin(String(safeMin));
    setDelayMax(String(safeMax));
    setMaxCount(String(safeCount));
    return { safeMin, safeMax, safeCount };
  }

  async function handleStart() {
    if (targets.length === 0) return toast.error('Select at least one target type');
    if (!senderName) {
      toast.error('Please set your sender name before launching a campaign');
      setShowSenderEdit(true);
      return;
    }
    const { safeMin, safeMax, safeCount } = normalizeNumericFields();

    setStarting(true);
    try {
      const { data } = await startCampaign({
        language,
        delayMin: safeMin,
        delayMax: safeMax,
        maxCount: safeCount,
        targets,
      });
      toast.success(`Campaign started — ${data.total} leads in queue`);
      await pollStatus();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to start campaign');
    } finally {
      if (mountedRef.current) setStarting(false);
    }
  }

  async function handleStop() {
    try {
      await stopCampaign();
      toast.success('Stopping campaign...');
      await pollStatus();
    } catch {
      toast.error('Could not stop campaign');
    }
  }

  const isRunning = Boolean(status?.running);
  const processed = (status?.sent || 0) + (status?.failed || 0) + (status?.skipped || 0);
  const progress = status?.total > 0 ? Math.round((processed / status.total) * 100) : 0;
  const currentStep = status?.total > 0 ? Math.min(status.total, processed + 1) : 0;

  return (
    <>
      <Modal open={open} onClose={onClose} title="🚀 Auto WhatsApp Outreach" size="lg">
        <div className="space-y-5">
          {!effectiveWaConnected && (
            <div className="bg-amber-900/30 border border-amber-700/50 rounded-xl p-3 text-xs text-amber-300 flex items-center gap-2">
              ⚠️ WhatsApp not connected — connect first using the header button.
            </div>
          )}

          {/* Sender Identity Strip */}
          <div className={`rounded-xl p-3 border text-xs flex flex-wrap items-center justify-between gap-2 ${
            isSenderConfirmed
              ? 'bg-emerald-950/30 border-emerald-500/25 text-emerald-200'
              : 'bg-amber-950/30 border-amber-500/35 text-amber-200'
          }`}>
            <div>
              <span>
                Sender identity: <strong>I&apos;m {senderName || 'Not set'}</strong>
              </span>
              {!isSenderConfirmed && (
                <p className="text-[11px] text-amber-300 mt-0.5">
                  Confirm your outreach sender name so every campaign message introduces you accurately.
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => setShowSenderEdit(true)}
              className="text-xs font-semibold text-emerald-300 hover:text-emerald-200 underline"
            >
              {senderName ? 'Edit name' : 'Set name'}
            </button>
          </div>

          {!isRunning && (
            <div className="space-y-4">
              <div>
                <span className="text-xs font-medium text-slate-400 block mb-2">Target leads without:</span>
                <div className="flex flex-wrap gap-2">
                  {TARGET_OPTIONS.map(opt => (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => toggleTarget(opt.key)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-all ${
                        targets.includes(opt.key)
                          ? 'bg-emerald-600/30 border-emerald-500 text-emerald-300'
                          : 'bg-surface2 border-border text-slate-400 hover:border-slate-500'
                      }`}
                    >
                      {opt.emoji} {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 items-end">
                <Select label="Language / Tone" options={LANGUAGES} value={language} onChange={e => setLanguage(e.target.value)} />
                <div className="flex flex-col gap-1.5">
                  <label htmlFor={minDelayId} className="text-xs font-medium text-slate-300 tracking-wide">Min Delay (sec)</label>
                  <input
                    id={minDelayId}
                    type="number"
                    className="input-aesthetic w-full text-xs font-mono"
                    min={15}
                    max={300}
                    value={delayMin}
                    onChange={e => setDelayMin(e.target.value)}
                    onBlur={normalizeNumericFields}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor={maxDelayId} className="text-xs font-medium text-slate-300 tracking-wide">Max Delay (sec)</label>
                  <input
                    id={maxDelayId}
                    type="number"
                    className="input-aesthetic w-full text-xs font-mono"
                    min={15}
                    max={600}
                    value={delayMax}
                    onChange={e => setDelayMax(e.target.value)}
                    onBlur={normalizeNumericFields}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor={maxCountId} className="text-xs font-medium text-slate-300 tracking-wide">Max Messages</label>
                  <input
                    id={maxCountId}
                    type="number"
                    className="input-aesthetic w-full text-xs font-mono"
                    min={1}
                    max={50}
                    value={maxCount}
                    onChange={e => setMaxCount(e.target.value)}
                    onBlur={normalizeNumericFields}
                  />
                </div>
              </div>

              <div className="bg-surface2 border border-border rounded-xl p-3 text-[11px] text-slate-400 space-y-1">
                <p>🛡️ <strong>Anti-Ban Protections Active:</strong></p>
                <ul className="list-disc list-inside space-y-0.5 ml-2">
                  <li>Random jitter delay ({delayMin || 30}-{delayMax || 55}s) between each message</li>
                  <li>Each message is uniquely generated by AI (no duplicate text)</li>
                  <li>Daily cap: max {maxCount || 30} messages this run</li>
                  <li>Only leads with valid phone numbers &amp; NEW status will be contacted</li>
                </ul>
              </div>

              <Button type="button" onClick={handleStart} disabled={!effectiveWaConnected || targets.length === 0 || starting} className="w-full">
                {starting ? <><Spinner size={4} className="text-white" /> Starting…</> : '🚀 Launch Campaign'}
              </Button>
            </div>
          )}

          {isRunning && (
            <div className="space-y-4">
              <div>
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <span className="text-slate-300 font-medium">
                    Sending {currentStep} of {status.total}...
                  </span>
                  <span className="text-emerald-400 font-mono">{progress}%</span>
                </div>
                <div className="h-2 bg-surface2 rounded-full overflow-hidden border border-border">
                  <div
                    className="h-full bg-gradient-to-r from-emerald-600 to-teal-500 rounded-full transition-all duration-500"
                    style={{ width: `${progress}%` }}
                  />
                </div>
              </div>

              <div className="grid grid-cols-4 gap-2 text-center">
                <div className="bg-surface2 rounded-lg p-2 border border-border">
                  <div className="text-lg font-bold font-mono text-emerald-400">{status.sent}</div>
                  <div className="text-[10px] text-slate-400">Sent</div>
                </div>
                <div className="bg-surface2 rounded-lg p-2 border border-border">
                  <div className="text-lg font-bold font-mono text-red-400">{status.failed}</div>
                  <div className="text-[10px] text-slate-400">Failed</div>
                </div>
                <div className="bg-surface2 rounded-lg p-2 border border-border">
                  <div className="text-lg font-bold font-mono text-amber-400">{status.skipped}</div>
                  <div className="text-[10px] text-slate-400">Skipped</div>
                </div>
                <div className="bg-surface2 rounded-lg p-2 border border-border">
                  <div className="text-lg font-bold font-mono text-slate-300">{status.total}</div>
                  <div className="text-[10px] text-slate-400">Total</div>
                </div>
              </div>

              {status.current && (
                <div className="flex items-center gap-2 text-xs text-slate-300 bg-surface2 p-2 rounded-lg border border-border">
                  <Spinner size={3} />
                  <span>Processing: <strong>{status.current}</strong></span>
                </div>
              )}

              <div className="bg-base border border-border rounded-xl p-3 max-h-48 overflow-y-auto">
                <p className="text-[10px] text-slate-500 uppercase tracking-wider mb-2 font-semibold">Activity Log</p>
                {(status.logs || []).slice(-15).reverse().map((log, i) => (
                  <div key={`${log.ts}-${i}`} className={`text-[11px] font-mono py-0.5 ${
                    log.type === 'success' ? 'text-emerald-400'
                    : log.type === 'error' ? 'text-red-400'
                    : log.type === 'warn' ? 'text-amber-400'
                    : 'text-slate-400'
                  }`}>
                    <span className="text-slate-600 mr-1">{new Date(log.ts).toLocaleTimeString()}</span>
                    {log.msg}
                  </div>
                ))}
              </div>

              <Button type="button" onClick={handleStop} variant="danger" className="w-full">
                ⏹ Stop Campaign
              </Button>
            </div>
          )}

          {!isRunning && status && processed > 0 && (
            <div className="bg-emerald-950/20 border border-emerald-700/30 rounded-xl p-4 text-center">
              <p className="text-sm font-semibold text-emerald-300 mb-1">✓ Campaign Complete</p>
              <p className="text-xs text-slate-400">
                {status.sent} sent · {status.failed} failed · {status.skipped} skipped
              </p>
            </div>
          )}
        </div>
      </Modal>

      <SenderNameModal
        open={showSenderEdit}
        onClose={() => setShowSenderEdit(false)}
        user={user}
      />
    </>
  );
}
