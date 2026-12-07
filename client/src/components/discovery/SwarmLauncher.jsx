import { useState, useEffect, useRef, useMemo } from 'react';
import toast from 'react-hot-toast';
import Button from '../ui/Button.jsx';
import Input from '../ui/Input.jsx';
import Select from '../ui/Select.jsx';
import Spinner from '../ui/Spinner.jsx';
import { IconMapPin, IconSparkles, IconCheck, IconTrophy, IconFlame } from '../ui/Icons.jsx';
import { startNicheSwarm, getNicheSwarmStatus } from '../../api/places.js';
import { COUNTRIES, INDIAN_STATES } from './DiscoveryForm.jsx';

const PRESET_NICHES = [
  'salon',
  'clinic',
  'dentist',
  'gym',
  'restaurant',
  'cafe',
  'coaching',
  'spa',
  'hotel',
  'electronics',
  'lawyer',
  'interior designer',
  'pharmacy',
  'bakery',
];

const PER_NICHE_OPTIONS = [
  { value: '5', label: '5 leads / niche' },
  { value: '10', label: '10 leads / niche (Default)' },
  { value: '15', label: '15 leads / niche' },
  { value: '20', label: '20 leads / niche' },
];

const MIN_REVIEW_OPTIONS = [
  { value: '0', label: '0+ reviews (Any)' },
  { value: '10', label: '10+ Google reviews' },
  { value: '20', label: '20+ Google reviews (Default)' },
  { value: '50', label: '50+ Google reviews' },
  { value: '100', label: '100+ Google reviews' },
];

const MAX_NICHES = 10;
const POLL_INTERVAL_MS = 1200;

const STATUS_BADGE = {
  queued:   { label: 'queued',   cls: 'bg-slate-500/15 text-slate-300 border-slate-500/30' },
  scanning: { label: 'scanning', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/35' },
  done:     { label: 'done',     cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35' },
  error:    { label: 'error',    cls: 'bg-rose-500/15 text-rose-300 border-rose-500/35' },
};

function IconBolt({ className = 'w-4 h-4' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
    </svg>
  );
}

function parseIntOrDefault(val, fallback) {
  const parsed = parseInt(val, 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

export default function SwarmLauncher({ onSwarmComplete }) {
  const [selectedNiches, setSelectedNiches] = useState([]);
  const [customNiches, setCustomNiches] = useState('');
  const [form, setForm] = useState({
    country: 'India',
    customCountry: '',
    state: '',
    location: '',
    lat: null,
    lng: null,
    useLocation: false,
    perNicheLimit: '10',
    minReviews: '20',
    strictNoWebsite: true,
  });
  const [geoLoading, setGeoLoading] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [status, setStatus] = useState(null);

  const wasRunningRef = useRef(false);
  const mountedRef = useRef(true);
  const onSwarmCompleteRef = useRef(onSwarmComplete);

  useEffect(() => {
    onSwarmCompleteRef.current = onSwarmComplete;
  }, [onSwarmComplete]);

  const set = k => e => setForm(p => ({ ...p, [k]: e.target.value }));
  const effectiveCountry = form.country === 'other' ? form.customCountry.trim() : form.country;
  const isIndia = form.country === 'India';

  const combinedNiches = useMemo(() => {
    const customList = customNiches
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    const seen = new Set();
    const merged = [];
    for (const raw of [...selectedNiches, ...customList]) {
      const key = raw.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(raw);
      }
    }
    return merged;
  }, [selectedNiches, customNiches]);

  function toggleNiche(niche) {
    setSelectedNiches(prev =>
      prev.includes(niche) ? prev.filter(n => n !== niche) : [...prev, niche]
    );
  }

  function handleCountryChange(e) {
    const next = e.target.value;
    setForm(p => ({ ...p, country: next, state: '' }));
  }

  function useMyLocation() {
    if (!navigator.geolocation) return toast.error('Geolocation is not supported by your browser');
    setGeoLoading(true);
    navigator.geolocation.getCurrentPosition(
      pos => {
        setForm(p => ({
          ...p,
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          useLocation: true,
          location: '',
          state: '',
        }));
        setGeoLoading(false);
        toast.success('Location captured via GPS');
      },
      err => {
        setGeoLoading(false);
        if (err.code === 1) {
          toast.error('Location permission denied. Please allow location in your browser.');
        } else {
          toast.error('Could not capture GPS. Select a country/city manually.');
        }
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 }
    );
  }

  async function fetchSwarmStatus({ allowCompletion = false } = {}) {
    try {
      const { data } = await getNicheSwarmStatus();
      if (!mountedRef.current) return;
      const next = data?.state ?? data;
      if (!next) return;

      setStatus(next);

      if (allowCompletion && wasRunningRef.current && !next.running) {
        wasRunningRef.current = false;
        const workersMatched = (next.workers || []).reduce((sum, w) => sum + (w.matched || 0), 0);
        const totalFound = next.totalLeadsSaved ?? workersMatched;
        if (next.error) {
          toast.error(next.error);
        } else {
          toast.success(`Swarm finished! Found ${totalFound} top-reviewed no-website leads`);
        }
        onSwarmCompleteRef.current?.(next);
      } else if (next.running) {
        wasRunningRef.current = true;
      }
    } catch {
      // Silent retry on transient polling failure
    }
  }

  useEffect(() => {
    mountedRef.current = true;
    fetchSwarmStatus({ allowCompletion: false });
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!status?.running) return undefined;
    const timer = setInterval(() => {
      fetchSwarmStatus({ allowCompletion: true });
    }, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [status?.running]);

  async function handleLaunch(e) {
    e.preventDefault();
    if (combinedNiches.length === 0) {
      return toast.error('Select at least one niche or enter a custom niche');
    }
    if (combinedNiches.length > MAX_NICHES) {
      return toast.error(`Select up to ${MAX_NICHES} niches per swarm`);
    }
    if (!effectiveCountry && !form.state.trim() && !form.location.trim() && !form.lat) {
      return toast.error('Please select a country, state/city, or use GPS');
    }

    setLaunching(true);
    try {
      const payload = {
        niches: combinedNiches,
        country: form.useLocation ? undefined : (effectiveCountry || undefined),
        state: form.useLocation ? undefined : (form.state.trim() || undefined),
        location: form.useLocation ? undefined : (form.location.trim() || undefined),
        lat: form.lat ?? undefined,
        lng: form.lng ?? undefined,
        perNicheLimit: parseIntOrDefault(form.perNicheLimit, 10),
        minReviews: parseIntOrDefault(form.minReviews, 20),
        strictNoWebsite: form.strictNoWebsite,
      };
      const { data } = await startNicheSwarm(payload);
      const initial = data?.state ?? data;
      wasRunningRef.current = Boolean(initial?.running ?? true);
      setStatus(initial);
    } catch (err) {
      const msg = err.response?.data?.error || 'Could not launch niche swarm';
      toast.error(msg);
      if (err.response?.status === 409) {
        fetchSwarmStatus({ allowCompletion: false });
      }
    } finally {
      setLaunching(false);
    }
  }

  const workers = status?.workers || [];
  const showBoard = Boolean(status?.running) || workers.length > 0;
  const totalNiches = status?.totalNiches || workers.length;
  const completedNiches = status?.completedNiches ?? workers.filter(w => w.status === 'done' || w.status === 'error').length;
  const progressPct = totalNiches > 0 ? Math.min(100, Math.round((completedNiches / totalNiches) * 100)) : 0;
  const workersMatched = workers.reduce((sum, w) => sum + (w.matched || 0), 0);
  const totalMatched = status?.running ? workersMatched : (status?.totalLeadsSaved ?? workersMatched);
  const isRunning = Boolean(status?.running);

  return (
    <div className="space-y-5">
      <form onSubmit={handleLaunch} className="space-y-4">
        {/* Niche Chip Selector + Custom Input */}
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-300">
              Target Niches <span className="text-slate-400 font-normal">(parallel worker per niche)</span>
            </span>
            <div className="flex items-center gap-2 text-[11px]">
              <span className={`font-mono px-2 py-0.5 rounded-md border ${
                combinedNiches.length > MAX_NICHES
                  ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                  : 'bg-[#0b1c15] text-emerald-300 border-emerald-500/20'
              }`}>
                {combinedNiches.length}/{MAX_NICHES} selected
              </span>
              {(selectedNiches.length > 0 || customNiches.trim()) && (
                <button
                  type="button"
                  onClick={() => { setSelectedNiches([]); setCustomNiches(''); }}
                  className="text-slate-400 hover:text-emerald-300 transition-colors"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {PRESET_NICHES.map(niche => {
              const active = selectedNiches.includes(niche);
              return (
                <button
                  key={niche}
                  type="button"
                  disabled={isRunning}
                  onClick={() => toggleNiche(niche)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition-all flex items-center gap-1.5 capitalize disabled:opacity-50 ${
                    active
                      ? 'bg-[#1a4335] text-emerald-200 border-emerald-500/50 shadow-sm'
                      : 'bg-[#0b1c15] text-slate-400 border-emerald-500/15 hover:text-slate-200 hover:border-emerald-500/30'
                  }`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${active ? 'bg-emerald-400' : 'bg-slate-600'}`} />
                  <span>{niche}</span>
                </button>
              );
            })}
          </div>

          <Input
            label="Custom Niches (comma-separated, optional)"
            placeholder="e.g. ro service, bridal makeup, dental implant"
            value={customNiches}
            onChange={e => setCustomNiches(e.target.value)}
            disabled={isRunning}
          />
        </div>

        {/* Location Controls */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          <div>
            <Select
              label="Country"
              options={COUNTRIES}
              value={form.country}
              onChange={handleCountryChange}
              disabled={form.useLocation || isRunning}
            />
            {form.country === 'other' && (
              <Input
                className="mt-2"
                placeholder="Enter country (e.g. Spain, Japan)…"
                value={form.customCountry}
                onChange={set('customCountry')}
                disabled={form.useLocation || isRunning}
              />
            )}
          </div>

          <div>
            {isIndia ? (
              <Select
                label="State (India)"
                options={INDIAN_STATES}
                value={form.state}
                onChange={set('state')}
                disabled={form.useLocation || isRunning}
              />
            ) : (
              <Input
                label="State / Region (Optional)"
                placeholder="e.g. California, London, Dubai"
                value={form.state}
                onChange={set('state')}
                disabled={form.useLocation || isRunning}
              />
            )}
          </div>

          <div>
            <Input
              label="City / Area (Optional)"
              placeholder={isIndia ? 'e.g. Lajpat Nagar, Delhi' : 'e.g. Austin, Manchester, Marina'}
              value={form.location}
              onChange={set('location')}
              disabled={form.useLocation || isRunning}
            />
            <div className="flex items-center justify-between mt-1.5">
              <button
                type="button"
                disabled={isRunning}
                onClick={useMyLocation}
                className="text-xs text-emerald-400 hover:text-emerald-300 flex items-center gap-1.5 transition-colors font-medium focus:outline-none focus-visible:underline disabled:opacity-50"
              >
                {geoLoading ? <Spinner size={3} /> : <IconMapPin className="w-3.5 h-3.5" />} Use my GPS location
              </button>
              {form.useLocation && (
                <span className="text-xs text-emerald-300 inline-flex items-center gap-1 bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/20">
                  GPS: {form.lat?.toFixed(3)}, {form.lng?.toFixed(3)}
                  <button
                    type="button"
                    aria-label="Clear GPS location"
                    className="ml-1 text-slate-400 hover:text-rose-400 text-sm leading-none"
                    onClick={() => setForm(p => ({ ...p, lat: null, lng: null, useLocation: false }))}
                  >
                    ×
                  </button>
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Swarm Parameters + Launch */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5 items-end">
          <Select
            label="Leads per niche"
            options={PER_NICHE_OPTIONS}
            value={form.perNicheLimit}
            onChange={set('perNicheLimit')}
            disabled={isRunning}
          />

          <Select
            label="Min Google Reviews"
            options={MIN_REVIEW_OPTIONS}
            value={form.minReviews}
            onChange={set('minReviews')}
            disabled={isRunning}
          />

          <Button
            type="submit"
            disabled={launching || isRunning}
            className="h-[42px] w-full shadow-md shadow-emerald-950/40"
          >
            {isRunning ? (
              <>
                <Spinner size={4} /> Swarm Running ({completedNiches}/{totalNiches})…
              </>
            ) : launching ? (
              <>
                <Spinner size={4} /> Launching Swarm…
              </>
            ) : (
              <>
                <IconBolt className="w-4 h-4" /> Launch Swarm ({combinedNiches.length} {combinedNiches.length === 1 ? 'Niche' : 'Niches'})
              </>
            )}
          </Button>
        </div>

        <label className="flex items-start sm:items-center gap-2.5 cursor-pointer select-none text-xs bg-[#0b1c15] border border-emerald-500/20 px-3.5 py-2.5 rounded-xl transition-colors hover:border-emerald-500/35">
          <input
            type="checkbox"
            checked={form.strictNoWebsite}
            disabled={isRunning}
            onChange={e => setForm(p => ({ ...p, strictNoWebsite: e.target.checked }))}
            className="accent-emerald-500 rounded cursor-pointer w-3.5 h-3.5 mt-0.5 sm:mt-0 shrink-0"
          />
          <IconFlame className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5 sm:mt-0" />
          <span className="text-emerald-200 font-medium">
            Strict NO_WEBSITE only
            <span className="text-slate-400 font-normal ml-1.5">
              — Only businesses with no website at all; uncheck to also include Social-Only / Broken sites
            </span>
          </span>
        </label>
      </form>

      {/* Live Swarm Worker Board */}
      {showBoard && (
        <div className="pt-4 border-t border-emerald-500/15 space-y-3.5 animate-fade-in">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <IconSparkles className="w-4 h-4 text-emerald-400" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-emerald-200">
                Live Swarm Worker Board
              </h3>
              <span className="text-[11px] font-mono text-slate-400">
                {completedNiches}/{totalNiches} completed
              </span>
            </div>

            <div className="flex items-center gap-2 text-xs font-mono px-2.5 py-1 rounded-lg bg-[#0b1c15] border border-emerald-500/25 text-emerald-300">
              <IconTrophy className="w-3.5 h-3.5 text-emerald-400" />
              <span>Matched: {totalMatched}</span>
            </div>
          </div>

          {/* Overall Progress Bar */}
          <div className="w-full h-2 rounded-full bg-[#07130e] border border-emerald-500/15 overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-emerald-600 via-emerald-400 to-teal-400 transition-all duration-300"
              style={{ width: `${progressPct}%` }}
            />
          </div>

          {status?.error && (
            <div className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-xl px-3.5 py-2.5">
              {status.error}
            </div>
          )}

          {/* Per-Niche Worker Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {workers.map(w => {
              const badge = STATUS_BADGE[w.status] || STATUS_BADGE.queued;
              return (
                <div
                  key={w.niche}
                  className="bg-[#0b1c15]/90 border border-emerald-500/15 rounded-xl p-3.5 flex flex-col gap-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-100 capitalize truncate">
                      {w.niche}
                    </span>
                    <span className={`inline-flex items-center gap-1 text-[10px] font-mono uppercase px-2 py-0.5 rounded-md border ${badge.cls}`}>
                      {w.status === 'scanning' && <Spinner size={3} className="w-3 h-3 text-amber-300" />}
                      {w.status === 'done' && <IconCheck className="w-3 h-3" />}
                      {badge.label}
                    </span>
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-slate-300">
                    <span>
                      Scanned: <strong className="font-mono text-slate-100">{w.scanned ?? 0}</strong>
                    </span>
                    <span>
                      Matched: <strong className="font-mono text-emerald-300">{w.matched ?? 0}</strong>
                    </span>
                  </div>

                  <div className="text-[11px] font-mono text-emerald-300/90 bg-[#07130e] border border-emerald-500/15 rounded-lg px-2.5 py-1">
                    Top: {w.topReviewCount ?? 0} reviews
                  </div>

                  {(w.error || w.message) && (
                    <p className={`text-[11px] leading-snug line-clamp-2 ${w.error ? 'text-rose-300' : 'text-slate-400'}`}>
                      {w.error || w.message}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
