import { useState } from 'react';
import toast from 'react-hot-toast';
import Button from '../ui/Button.jsx';
import Input from '../ui/Input.jsx';
import Select from '../ui/Select.jsx';
import Spinner from '../ui/Spinner.jsx';
import SwarmLauncher from './SwarmLauncher.jsx';
import { IconGlobe, IconMapPin, IconSparkles, IconSave, IconFlame, IconSearch } from '../ui/Icons.jsx';
import { saveSearch } from '../../api/places.js';

export const COUNTRIES = [
  { value: 'India', label: 'India' },
  { value: 'United States', label: 'United States (USA)' },
  { value: 'United Kingdom', label: 'United Kingdom (UK)' },
  { value: 'United Arab Emirates', label: 'United Arab Emirates (UAE)' },
  { value: 'Canada', label: 'Canada' },
  { value: 'Australia', label: 'Australia' },
  { value: 'Germany', label: 'Germany' },
  { value: 'Singapore', label: 'Singapore' },
  { value: 'Saudi Arabia', label: 'Saudi Arabia' },
  { value: 'France', label: 'France' },
  { value: 'Netherlands', label: 'Netherlands' },
  { value: 'Ireland', label: 'Ireland' },
  { value: 'New Zealand', label: 'New Zealand' },
  { value: 'other', label: 'Other Country…' },
];

export const INDIAN_STATES = [
  { value: '', label: 'All / Select State…' },
  { value: 'Delhi', label: 'Delhi / NCR' },
  { value: 'Maharashtra', label: 'Maharashtra' },
  { value: 'Karnataka', label: 'Karnataka' },
  { value: 'Haryana', label: 'Haryana' },
  { value: 'Uttar Pradesh', label: 'Uttar Pradesh' },
  { value: 'Gujarat', label: 'Gujarat' },
  { value: 'Punjab', label: 'Punjab' },
  { value: 'Rajasthan', label: 'Rajasthan' },
  { value: 'Tamil Nadu', label: 'Tamil Nadu' },
  { value: 'Telangana', label: 'Telangana' },
  { value: 'West Bengal', label: 'West Bengal' },
  { value: 'Kerala', label: 'Kerala' },
  { value: 'Madhya Pradesh', label: 'Madhya Pradesh' },
  { value: 'Bihar', label: 'Bihar' },
  { value: 'Andhra Pradesh', label: 'Andhra Pradesh' },
  { value: 'Goa', label: 'Goa' },
  { value: 'Himachal Pradesh', label: 'Himachal Pradesh' },
  { value: 'Uttarakhand', label: 'Uttarakhand' },
  { value: 'Jharkhand', label: 'Jharkhand' },
  { value: 'Chhattisgarh', label: 'Chhattisgarh' },
  { value: 'Odisha', label: 'Odisha' },
  { value: 'Assam', label: 'Assam' },
  { value: 'Chandigarh', label: 'Chandigarh' },
  { value: 'Jammu and Kashmir', label: 'Jammu & Kashmir' },
  { value: 'Puducherry', label: 'Puducherry' },
];

const CATEGORIES = [
  'salon', 'clinic', 'hospital', 'dentist', 'restaurant', 'cafe', 'gym', 'spa',
  'hotel', 'school', 'coaching', 'pharmacy', 'bakery', 'electronics', 'lawyer',
  'interior designer', 'caterer', 'travel agency', 'jewellery shop', 'other',
].map(c => ({ value: c, label: c.charAt(0).toUpperCase() + c.slice(1) }));

CATEGORIES.unshift({ value: '', label: 'Select category…' });

const LEAD_COUNT_OPTIONS = [
  { value: '10', label: '10 leads (Fastest)' },
  { value: '20', label: '20 leads (Standard)' },
  { value: '30', label: '30 leads' },
  { value: '40', label: '40 leads' },
  { value: '50', label: '50 leads' },
  { value: '60', label: '60 leads (Max)' },
];

const PLATFORM_SOURCES = [
  { id: 'google_maps',   label: 'Google Maps',   hint: 'Official Places API' },
  { id: 'web_social',    label: 'Web & Social',  hint: 'IG / FB / Justdial / IndiaMART' },
  { id: 'reddit',        label: 'Reddit Intent', hint: 'Active website buyers' },
];

export default function DiscoveryForm({ loading, onSearch, onCollapse, onSwarmComplete }) {
  const [mode, setMode] = useState('single');
  const [form, setForm] = useState({
    country: 'India',
    customCountry: '',
    state: '',
    location: '',
    category: '',
    customCategory: '',
    onlyNeedWebsite: true,
    sources: ['google_maps', 'web_social', 'reddit'],
    lat: null,
    lng: null,
    useLocation: false,
    limit: '20',
  });
  const [geoLoading, setGeoLoading] = useState(false);
  const [saveName, setSaveName]     = useState('');
  const [showSave, setShowSave]     = useState(false);

  const set = k => e => setForm(p => ({ ...p, [k]: e.target.value }));
  const effectiveCountry = form.country === 'other' ? form.customCountry.trim() : form.country;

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

  function toggleSource(id) {
    setForm(p => {
      const exists = p.sources.includes(id);
      if (exists && p.sources.length === 1) {
        toast.error('Select at least one platform');
        return p;
      }
      return {
        ...p,
        sources: exists ? p.sources.filter(s => s !== id) : [...p.sources, id],
      };
    });
  }

  async function handleSubmit(e) {
    e.preventDefault();
    const cat = form.category === 'other' ? form.customCategory.trim() : form.category;
    const onlyReddit = form.sources.length === 1 && form.sources[0] === 'reddit';

    if (!cat && !onlyReddit) return toast.error('Please select a business category');
    if (!onlyReddit && !effectiveCountry && !form.state && !form.location && !form.lat) {
      return toast.error('Please select a country, state/city, or use GPS');
    }

    onSearch({
      category: cat || undefined,
      country:  form.useLocation ? undefined : (effectiveCountry || undefined),
      state:    form.useLocation ? undefined : (form.state.trim() || undefined),
      location: form.useLocation ? undefined : (form.location.trim() || undefined),
      lat:      form.lat || undefined,
      lng:      form.lng || undefined,
      onlyNeedWebsite: form.onlyNeedWebsite,
      sources:  form.sources,
      limit:    parseInt(form.limit, 10) || 20,
    });
  }

  async function handleSave() {
    if (!saveName.trim()) return toast.error('Enter a name for this search');
    const cat = form.category === 'other' ? form.customCategory.trim() : form.category;
    try {
      await saveSearch({
        name: saveName.trim(),
        category: cat,
        country: effectiveCountry,
        state: form.state,
        location: form.location,
        onlyNeedWebsite: form.onlyNeedWebsite,
        sources: form.sources,
        limit: parseInt(form.limit, 10) || 20,
      });
      toast.success('Search saved!');
      setSaveName(''); setShowSave(false);
    } catch {
      toast.error('Could not save search');
    }
  }

  const isIndia = form.country === 'India';

  return (
    <section aria-label="Lead Discovery" className="card-aesthetic rounded-2xl p-6 border border-emerald-500/15 shadow-lg relative overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-xl bg-emerald-500/15 border border-emerald-500/25 flex items-center justify-center text-emerald-400">
            <IconGlobe className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-slate-100 tracking-tight">
              {mode === 'swarm' ? 'Swarm Niche Hunter' : 'Discover Global & Local Hot Leads'}
            </h2>
            <p className="text-xs text-slate-400">
              {mode === 'swarm'
                ? 'Launch parallel per-niche workers to find highest-reviewed businesses with no website'
                : 'Search businesses in India or abroad that need a website, then reach out via Email or WhatsApp'}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center bg-[#122c22]/90 border border-emerald-500/20 rounded-xl p-1 text-xs">
            <button
              type="button"
              onClick={() => setMode('single')}
              className={`px-3 py-1.5 rounded-lg transition-all flex items-center gap-1.5 ${
                mode === 'single'
                  ? 'bg-[#1a4335] text-emerald-300 font-medium border border-emerald-500/40'
                  : 'text-slate-400 hover:text-emerald-200'
              }`}
            >
              <IconSearch className="w-3.5 h-3.5" /> Single Search
            </button>
            <button
              type="button"
              onClick={() => setMode('swarm')}
              className={`px-3 py-1.5 rounded-lg transition-all flex items-center gap-1.5 ${
                mode === 'swarm'
                  ? 'bg-[#1a4335] text-emerald-300 font-medium border border-emerald-500/40'
                  : 'text-slate-400 hover:text-emerald-200'
              }`}
            >
              <IconSparkles className="w-3.5 h-3.5" /> Swarm Niche Hunter
            </button>
          </div>
          {onCollapse && (
            <Button type="button" size="sm" variant="ghost" onClick={onCollapse} className="text-xs text-slate-400 hover:text-slate-200">
              Hide Search
            </Button>
          )}
        </div>
      </div>

      {mode === 'swarm' ? (
        <SwarmLauncher onSwarmComplete={onSwarmComplete} />
      ) : (
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Platform Selector */}
        <div>
          <span className="text-xs font-medium text-slate-400 block mb-2">
            Platforms to Scrape
          </span>
          <div className="flex flex-wrap gap-2">
            {PLATFORM_SOURCES.map(src => {
              const active = form.sources.includes(src.id);
              return (
                <button
                  key={src.id}
                  type="button"
                  onClick={() => toggleSource(src.id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition-all flex items-center gap-2 ${
                    active
                      ? 'bg-[#1a4335] text-emerald-200 border-emerald-500/50 shadow-sm'
                      : 'bg-[#0b1c15] text-slate-400 border-emerald-500/15 hover:text-slate-200 hover:border-emerald-500/30'
                  }`}
                >
                  <span className={`w-2 h-2 rounded-full ${active ? 'bg-emerald-400' : 'bg-slate-600'}`} />
                  <span>{src.label}</span>
                  <span className="text-[10px] text-slate-400 hidden sm:inline">({src.hint})</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Row 1: Geography (Country, State/Region, City) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          <div>
            <Select
              label="Country"
              options={COUNTRIES}
              value={form.country}
              onChange={handleCountryChange}
              disabled={form.useLocation}
            />
            {form.country === 'other' && (
              <Input
                className="mt-2"
                placeholder="Enter country (e.g. Spain, Japan)…"
                value={form.customCountry}
                onChange={set('customCountry')}
                disabled={form.useLocation}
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
                disabled={form.useLocation}
              />
            ) : (
              <Input
                label="State / Region (Optional)"
                placeholder="e.g. California, London, Dubai"
                value={form.state}
                onChange={set('state')}
                disabled={form.useLocation}
              />
            )}
          </div>

          <div>
            <Input
              label="City / Area (Optional)"
              placeholder={isIndia ? 'e.g. Lajpat Nagar, Delhi' : 'e.g. Austin, Manchester, Marina'}
              value={form.location}
              onChange={set('location')}
              disabled={form.useLocation}
            />
            <div className="flex items-center justify-between mt-1.5">
              <button
                type="button"
                onClick={useMyLocation}
                className="text-xs text-emerald-400 hover:text-emerald-300 flex items-center gap-1.5 transition-colors font-medium focus:outline-none focus-visible:underline"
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

        {/* Row 2: Business Category, Lead Count + Filter, Submit */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5 items-end">
          <div>
            <Select
              label="Business Category"
              options={CATEGORIES}
              value={form.category}
              onChange={set('category')}
            />
            {form.category === 'other' && (
              <Input
                className="mt-2"
                placeholder="Custom category (e.g. roofing, medspa)…"
                value={form.customCategory}
                onChange={set('customCategory')}
              />
            )}
          </div>

          <div>
            <Select
              label="How Many Leads?"
              options={LEAD_COUNT_OPTIONS}
              value={form.limit}
              onChange={set('limit')}
            />
            <label className="flex items-center gap-2 mt-2 cursor-pointer select-none text-xs text-emerald-300 font-medium bg-emerald-500/10 border border-emerald-500/25 px-3 py-2 rounded-xl transition-colors hover:bg-emerald-500/15">
              <input
                type="checkbox"
                checked={form.onlyNeedWebsite}
                onChange={e => setForm(p => ({ ...p, onlyNeedWebsite: e.target.checked }))}
                className="accent-emerald-500 rounded cursor-pointer w-3.5 h-3.5"
              />
              <IconFlame className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>Hot Leads Only (Need Website)</span>
            </label>
          </div>

          <div className="flex gap-2.5 items-stretch">
            <Button type="submit" disabled={loading} className="flex-1 h-[42px] shadow-md shadow-emerald-950/40">
              {loading ? (
                <><Spinner size={4} /> Finding Leads…</>
              ) : (
                <><IconSparkles className="w-4 h-4" /> Find Leads</>
              )}
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setShowSave(s => !s)}
              className="h-[42px] px-3.5"
              title="Save this search preset"
              aria-label="Save search"
            >
              <IconSave className="w-4 h-4 text-emerald-300" />
            </Button>
          </div>
        </div>

        {showSave && (
          <div className="flex flex-wrap gap-2 mt-3 pt-4 border-t border-emerald-500/15 items-center animate-fade-in">
            <Input
              placeholder="Name this search (e.g. Austin Dentists, Dubai Salons)…"
              value={saveName}
              onChange={e => setSaveName(e.target.value)}
              className="max-w-xs"
            />
            <Button type="button" size="sm" onClick={handleSave}>Save Preset</Button>
          </div>
        )}
      </form>
      )}
    </section>
  );
}
