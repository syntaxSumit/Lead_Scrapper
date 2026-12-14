import { useState, useEffect, useId } from 'react';
import Modal from '../ui/Modal.jsx';
import Button from '../ui/Button.jsx';
import Select from '../ui/Select.jsx';
import Spinner from '../ui/Spinner.jsx';
import SenderNameModal from '../auth/SenderNameModal.jsx';
import { IconMail, IconWhatsApp, IconSend, IconSparkles, IconCheck } from '../ui/Icons.jsx';
import { generateOutreach } from '../../api/outreach.js';
import { updateLead } from '../../api/leads.js';
import { sendSingleWA, getWAStatus } from '../../api/whatsapp.js';
import { waLink, mailtoLink, gmailLink } from '../../utils/format.js';
import useStore from '../../store/index.js';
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

  const user = useStore(s => s.user);
  const storeWaConnected = useStore(s => s.waConnected);
  const setWaConnected = useStore(s => s.setWaConnected);
  const senderName = (user?.senderName || user?.name || '').trim();
  const effectiveWaConnected = Boolean(waConnected || storeWaConnected);

  const [lang, setLang] = useState('english');
  const [activeTab, setActiveTab] = useState('whatsapp');
  const [loading, setLoading] = useState(false);
  const [sendingWA, setSendingWA] = useState(false);
  const [savingStatus, setSavingStatus] = useState(false);
  const [isWaReady, setIsWaReady] = useState(effectiveWaConnected);
  const [showSenderEdit, setShowSenderEdit] = useState(false);

  const [waText, setWaText] = useState('');
  const [emailTo, setEmailTo] = useState('');
  const [emailSubject, setEmailSubject] = useState('');
  const [emailBody, setEmailBody] = useState('');

  useEffect(() => {
    setIsWaReady(effectiveWaConnected);
    if (!open || effectiveWaConnected) return undefined;
    let cancelled = false;
    getWAStatus()
      .then(r => {
        if (cancelled) return;
        const connected = Boolean(r.data?.connected);
        setIsWaReady(connected);
        setWaConnected(connected);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [open, effectiveWaConnected, setWaConnected]);

  // Only reset draft fields & default tab when opening or switching to a different lead
  useEffect(() => {
    if (!lead || !open) return;
    setWaText(lead.outreach?.whatsapp || lead.pitchPlaybook?.firstMessage || '');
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
      const { data } = await generateOutreach(lead._id, lang, senderName || undefined);
      setWaText(data.outreach?.whatsapp || '');
      setEmailSubject(data.outreach?.emailSubject || '');
      setEmailBody(data.outreach?.emailBody || '');
      onLeadUpdate?.({ ...lead, outreach: data.outreach });
      toast.success('Generated tailored outreach pitch');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to generate outreach');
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

  async function handleSaveEmail() {
    setSavingStatus(true);
    try {
      const { data } = await updateLead(lead._id, { email: emailTo.trim() });
      onLeadUpdate?.(data);
      toast.success(emailTo.trim() ? 'Email saved' : 'Email cleared');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not save email');
    } finally {
      setSavingStatus(false);
    }
  }

  async function handleMarkContacted(channel) {
    setSavingStatus(true);
    try {
      const { data } = await updateLead(lead._id, {
        pipelineStatus: 'CONTACTED',
        email: emailTo.trim(),
        notes: lead.notes || `Contacted via ${channel}`,
      });
      onLeadUpdate?.(data);
      toast.success(`Marked contacted via ${channel}`);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not update lead status');
    } finally {
      setSavingStatus(false);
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
    <>
      <Modal open={open} onClose={onClose} title={`Outreach — ${lead.name}`} size="lg">
        <div className="space-y-4">
          {/* Sender Identity Strip */}
          <div className={`flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-xl border text-xs ${
            senderName && user?.senderNameConfirmed
              ? 'bg-emerald-950/30 border-emerald-500/25 text-emerald-200'
              : 'bg-amber-950/30 border-amber-500/35 text-amber-200'
          }`}>
            <span>
              Sending as: <strong>I&apos;m {senderName || 'Not set'}</strong>
              {(!senderName || !user?.senderNameConfirmed) && (
                <span className="ml-2 text-[11px] text-amber-300">(Set your name for personalized pitches)</span>
              )}
            </span>
            <button
              type="button"
              onClick={() => setShowSenderEdit(true)}
              className="text-xs font-semibold text-emerald-300 hover:text-emerald-200 underline"
            >
              {senderName ? 'Edit name' : 'Set name'}
            </button>
          </div>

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
              {loading ? <><Spinner size={4} className="text-white" /> Crafting Pitch…</> : <><IconSparkles className="w-4 h-4" /> Generate Pitch</>}
            </Button>
          </div>

          {!outreach && (
            <div className="rounded-xl bg-[#0b1c15] border border-emerald-500/15 px-3.5 py-2 text-xs text-slate-300">
              Click <strong>Generate Pitch</strong> above to draft AI messages, or compose and send manually below.
            </div>
          )}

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
                <span>Email {emailTo.trim() ? `(${emailTo.trim()})` : ''}</span>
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
                  placeholder={`Hi ${lead.name}! I'm ${senderName || 'from make4yu'}...`}
                  className="input font-sans text-xs w-full leading-relaxed"
                  aria-label="WhatsApp message"
                />
                <div className="flex flex-wrap gap-2 justify-end items-center">
                  <Button type="button" size="sm" variant="secondary" onClick={() => copyText(waText)}>
                    Copy Text
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={savingStatus}
                    onClick={() => handleMarkContacted('WhatsApp')}
                    title="Mark lead as Contacted after sending"
                  >
                    <IconCheck className="w-3.5 h-3.5 text-emerald-400" /> Mark Contacted
                  </Button>
                  {hasValidWa ? (
                    <>
                      {isWaReady && (
                        <Button type="button" size="sm" variant="primary" onClick={handleSendConnectedWA} disabled={sendingWA}>
                          {sendingWA ? <><Spinner size={3} className="text-white" /> Sending…</> : <><IconSend className="w-3.5 h-3.5" /> Send via WhatsApp</>}
                        </Button>
                      )}
                      <a
                        href={waUrl}
                        target="_blank"
                        rel="noopener noreferrer"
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
                  <div className="flex gap-2">
                    <input
                      id={emailToId}
                      type="email"
                      placeholder="Enter or verify client email (auto-extracted when available on website)…"
                      value={emailTo}
                      onChange={e => setEmailTo(e.target.value)}
                      className="input text-xs flex-1"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={savingStatus}
                      onClick={handleSaveEmail}
                    >
                      Save Email
                    </Button>
                  </div>
                </div>
                <div>
                  <label htmlFor={emailSubjectId} className="text-xs text-slate-400 font-medium block mb-1">Subject</label>
                  <input
                    id={emailSubjectId}
                    value={emailSubject}
                    onChange={e => setEmailSubject(e.target.value)}
                    placeholder="Quick idea for your business website"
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
                    placeholder={`Hello ${lead.name} team, I'm ${senderName || 'from make4yu'}...`}
                    className="input text-xs font-sans w-full leading-relaxed"
                  />
                </div>
                <div className="flex flex-wrap gap-2 justify-end items-center">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => copyText(`To: ${emailTo.trim()}\nSubject: ${emailSubject}\n\n${emailBody}`)}
                  >
                    Copy Email
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={savingStatus}
                    onClick={() => handleMarkContacted('Email')}
                    title="Save email & mark lead as Contacted"
                  >
                    <IconCheck className="w-3.5 h-3.5 text-emerald-400" /> Mark Contacted
                  </Button>
                  {hasEmailContent && (
                    <>
                      <a
                        href={mailtoUrl}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium bg-[#122c22] hover:bg-[#18382c] text-emerald-100 border border-emerald-500/25 transition-colors"
                      >
                        <IconMail className="w-3.5 h-3.5" /> Mail App
                      </a>
                      <a
                        href={gmailUrl}
                        target="_blank"
                        rel="noopener noreferrer"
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
                  {outreach?.callScript || `Hi, I'm ${senderName || 'calling'} from make4yu. I came across ${lead.name} and wanted to share a quick website growth idea...`}
                </div>
                <div className="flex flex-wrap gap-2 justify-end">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => copyText(outreach?.callScript || '')}
                    disabled={!outreach?.callScript}
                  >
                    Copy Script
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={savingStatus}
                    onClick={() => handleMarkContacted('Phone Call')}
                  >
                    <IconCheck className="w-3.5 h-3.5 text-emerald-400" /> Mark Contacted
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
