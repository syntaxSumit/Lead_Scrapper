import { useState, useEffect, useId } from 'react';
import Modal from '../ui/Modal.jsx';
import Button from '../ui/Button.jsx';
import Select from '../ui/Select.jsx';
import Spinner from '../ui/Spinner.jsx';
import { IconMail, IconWhatsApp, IconSend, IconSparkles, IconCheck } from '../ui/Icons.jsx';
import { generateOutreach } from '../../api/outreach.js';
import { updateLead } from '../../api/leads.js';
import { sendSingleWA, getWAStatus } from '../../api/whatsapp.js';
import { waLink, mailtoLink, gmailLink } from '../../utils/format.js';
import toast from 'react-hot-toast';

const LANGUAGES = [
  { value: 'english', label: 'English (Global & Professional)' },
  { value: 'hinglish', label: 'Hinglish (Casual Mix)' },
  { value: 'hindi', label: 'Hindi (Formal Devanagari)' },
];

export default function OutreachModal({ open, onClose, lead, onLeadUpdate, waConnected = false }) {
  const emailToId = useId();
  const emailSubjectId = useId();
  const emailBodyId = useId();

  const [lang, setLang] = useState('english');
  const [activeTab, setActiveTab] = useState('whatsapp');
  const [loading, setLoading] = useState(false);
  const [sendingWA, setSendingWA] = useState(false);
  const [isWaReady, setIsWaReady] = useState(waConnected);

  const [waText, setWaText] = useState('');
  const [emailTo, setEmailTo] = useState('');
  const [emailSubject, setEmailSubject] = useState('');
  const [emailBody, setEmailBody] = useState('');

  useEffect(() => {
    setIsWaReady(waConnected);
    if (!open || waConnected) return undefined;
    let cancelled = false;
    getWAStatus()
      .then(r => { if (!cancelled) setIsWaReady(Boolean(r.data?.connected)); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [open, waConnected]);

  // Only reset draft fields & default tab when opening or switching to a different lead
  useEffect(() => {
    if (!lead || !open) return;
    setWaText(lead.outreach?.whatsapp || '');
    setEmailTo(lead.email || '');
    setEmailSubject(lead.outreach?.emailSubject || '');
    setEmailBody(lead.outreach?.emailBody || '');
    if (lead.outreach?.language) setLang(lead.outreach.language);
    if (!lead.phone && lead.email) setActiveTab('email');
    else setActiveTab('whatsapp');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lead?._id, open]);

  if (!lead) return null;

  const outreach = lead.outreach;
  const phone = lead.phone || '';
  const waUrl = waLink(phone, waText);
  const hasValidWa = waUrl !== '#';
  const hasEmailContent = Boolean(emailSubject.trim() || emailBody.trim());
  const mailtoUrl = hasEmailContent
    ? mailtoLink({ to: emailTo.trim(), subject: emailSubject, body: emailBody })
    : '#';
  const gmailUrl = hasEmailContent
    ? gmailLink({ to: emailTo.trim(), subject: emailSubject, body: emailBody })
    : '#';

  async function handleGenerate() {
    setLoading(true);
    try {
      const { data } = await generateOutreach(lead._id, lang);
      setWaText(data.outreach?.whatsapp || '');
      setEmailSubject(data.outreach?.emailSubject || '');
      setEmailBody(data.outreach?.emailBody || '');
      onLeadUpdate?.({ ...lead, outreach: data.outreach });
      toast.success('Generated tailored outreach pitch');
    } catch {
      toast.error('Failed to generate outreach');
    } finally {
      setLoading(false);
    }
  }

  async function handleSendConnectedWA() {
    if (!phone) return toast.error('No phone number available for this lead');
    if (!waText.trim()) return toast.error('Generate or type a message first');
    setSendingWA(true);
    try {
      const { data } = await sendSingleWA({ leadId: lead._id, phone, message: waText });
      if (data.lead) onLeadUpdate?.(data.lead);
      toast.success(`WhatsApp sent to ${lead.name}`);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not send via connected WhatsApp');
    } finally {
      setSendingWA(false);
    }
  }

  async function handleMarkContacted(channel) {
    try {
      const { data } = await updateLead(lead._id, {
        pipelineStatus: 'CONTACTED',
        email: emailTo.trim() || undefined,
        notes: lead.notes || `Contacted via ${channel}`,
      });
      onLeadUpdate?.(data);
      toast.success(`Marked contacted via ${channel}`);
    } catch {
      toast.error('Could not update lead status');
    }
  }

  async function copyText(text) {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Copied to clipboard');
    } catch {
      toast.error('Copy failed');
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={`Outreach — ${lead.name}`} size="lg">
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row items-end gap-3 bg-surface2 p-3.5 rounded-xl border border-border">
          <div className="flex-1 w-full">
            <Select
              label="Pitch Language"
              options={LANGUAGES}
              value={lang}
              onChange={e => setLang(e.target.value)}
            />
          </div>
          <Button type="button" onClick={handleGenerate} disabled={loading} className="w-full sm:w-auto h-[42px]">
            {loading ? <><Spinner size={4} /> Crafting Pitch…</> : <><IconSparkles className="w-4 h-4" /> Generate Pitch</>}
          </Button>
        </div>

        {!outreach ? (
          <div className="text-center py-8 text-slate-400 text-sm">
            Click &ldquo;Generate Pitch&rdquo; above to draft a tailored WhatsApp, Email, and Call script.
          </div>
        ) : (
          <div className="space-y-3">
            <div role="tablist" className="flex border-b border-border text-xs font-medium">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'whatsapp'}
                className={`px-4 py-2.5 border-b-2 transition-colors flex items-center gap-1.5 ${
                  activeTab === 'whatsapp'
                    ? 'border-emerald-500 text-emerald-300'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
                onClick={() => setActiveTab('whatsapp')}
              >
                <IconWhatsApp className="w-3.5 h-3.5" />
                <span>WhatsApp ({phone ? phone : 'No Phone'})</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'email'}
                className={`px-4 py-2.5 border-b-2 transition-colors flex items-center gap-1.5 ${
                  activeTab === 'email'
                    ? 'border-emerald-500 text-emerald-300'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
                onClick={() => setActiveTab('email')}
              >
                <IconMail className="w-3.5 h-3.5" />
                <span>Email {emailTo ? `(${emailTo})` : ''}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'phone'}
                className={`px-4 py-2.5 border-b-2 transition-colors ${
                  activeTab === 'phone'
                    ? 'border-emerald-500 text-emerald-300'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
                onClick={() => setActiveTab('phone')}
              >
                Call Script
              </button>
            </div>

            {activeTab === 'whatsapp' && (
              <div className="space-y-3">
                <textarea
                  rows={6}
                  value={waText}
                  onChange={e => setWaText(e.target.value)}
                  className="input font-sans text-xs w-full leading-relaxed"
                  aria-label="WhatsApp message"
                />
                <div className="flex flex-wrap gap-2 justify-end items-center">
                  <Button type="button" size="sm" variant="secondary" onClick={() => copyText(waText)}>
                    Copy Text
                  </Button>
                  {hasValidWa ? (
                    <>
                      {isWaReady && (
                        <Button type="button" size="sm" variant="primary" onClick={handleSendConnectedWA} disabled={sendingWA}>
                          {sendingWA ? <><Spinner size={3} /> Sending…</> : <><IconSend className="w-3.5 h-3.5" /> Send via WhatsApp</>}
                        </Button>
                      )}
                      <a
                        href={waUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => handleMarkContacted('WhatsApp')}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-200 border border-emerald-500/30 transition-colors"
                      >
                        <IconWhatsApp className="w-3.5 h-3.5" /> Open wa.me
                      </a>
                    </>
                  ) : (
                    <span className="text-xs text-amber-400">
                      No valid WhatsApp number listed — use the Email tab instead.
                    </span>
                  )}
                </div>
              </div>
            )}

            {activeTab === 'email' && (
              <div className="space-y-3">
                <div>
                  <label htmlFor={emailToId} className="text-xs text-slate-400 font-medium block mb-1">Client Email (To)</label>
                  <input
                    id={emailToId}
                    type="email"
                    placeholder="Enter or verify client email (auto-extracted when available on website)…"
                    value={emailTo}
                    onChange={e => setEmailTo(e.target.value)}
                    className="input text-xs w-full"
                  />
                </div>
                <div>
                  <label htmlFor={emailSubjectId} className="text-xs text-slate-400 font-medium block mb-1">Subject</label>
                  <input
                    id={emailSubjectId}
                    value={emailSubject}
                    onChange={e => setEmailSubject(e.target.value)}
                    className="input text-xs font-medium w-full"
                  />
                </div>
                <div>
                  <label htmlFor={emailBodyId} className="text-xs text-slate-400 font-medium block mb-1">Body</label>
                  <textarea
                    id={emailBodyId}
                    rows={7}
                    value={emailBody}
                    onChange={e => setEmailBody(e.target.value)}
                    className="input text-xs font-sans w-full leading-relaxed"
                  />
                </div>
                <div className="flex flex-wrap gap-2 justify-end items-center">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => copyText(`To: ${emailTo}\nSubject: ${emailSubject}\n\n${emailBody}`)}
                  >
                    Copy Email
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => handleMarkContacted('Email')}
                    title="Save email & mark lead as Contacted"
                  >
                    <IconCheck className="w-3.5 h-3.5 text-emerald-400" /> Mark Contacted
                  </Button>
                  {hasEmailContent && (
                    <>
                      <a
                        href={mailtoUrl}
                        onClick={() => handleMarkContacted('Email')}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium bg-[#122c22] hover:bg-[#18382c] text-emerald-100 border border-emerald-500/25 transition-colors"
                      >
                        <IconMail className="w-3.5 h-3.5" /> Mail App
                      </a>
                      <a
                        href={gmailUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => handleMarkContacted('Gmail')}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white shadow-sm border border-emerald-400/30 transition-all"
                      >
                        <IconMail className="w-3.5 h-3.5" /> Open in Gmail
                      </a>
                    </>
                  )}
                </div>
              </div>
            )}

            {activeTab === 'phone' && (
              <div className="space-y-3">
                <p className="text-xs text-slate-400">
                  30-second conversational opening script targeted to {lead.name}:
                </p>
                <div className="bg-surface2 p-3.5 rounded-xl border border-border text-xs text-slate-200 leading-relaxed font-sans whitespace-pre-wrap">
                  {outreach.callScript}
                </div>
                <div className="flex flex-wrap gap-2 justify-end">
                  <Button type="button" size="sm" variant="secondary" onClick={() => copyText(outreach.callScript)}>
                    Copy Script
                  </Button>
                  {phone && (
                    <a
                      href={`tel:${phone}`}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium bg-gradient-to-r from-emerald-600 to-teal-600 text-white border border-emerald-400/30"
                    >
                      Call {phone}
                    </a>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
