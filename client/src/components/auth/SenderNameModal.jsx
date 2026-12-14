import { useState, useEffect } from 'react';
import Modal from '../ui/Modal.jsx';
import Input from '../ui/Input.jsx';
import Button from '../ui/Button.jsx';
import Spinner from '../ui/Spinner.jsx';
import { useAuth } from '../../hooks/useAuth.js';

export default function SenderNameModal({ open, onClose, user, blocking = false, onSaved }) {
  const { handleUpdateSenderName, loading } = useAuth();
  const [senderName, setSenderName] = useState('');

  useEffect(() => {
    if (open) {
      setSenderName(user?.senderName || user?.name || '');
    }
  }, [open, user?.senderName, user?.name]);

  const previewName = senderName.trim() || 'Your Name';

  async function onSubmit(e) {
    e.preventDefault();
    const updated = await handleUpdateSenderName(senderName);
    if (updated) {
      onSaved?.(updated);
      if (!blocking) onClose?.();
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      dismissible={!blocking}
      title={blocking ? 'Confirm Your Outreach Name' : 'Edit Outreach Sender Name'}
      size="sm"
    >
      <form onSubmit={onSubmit} className="space-y-4">
        <p className="text-xs text-slate-300 leading-relaxed">
          Every WhatsApp, Email, and Call Pitch generated for your leads will introduce you automatically as{' '}
          <strong className="text-emerald-300">I&apos;m {previewName}</strong>.
        </p>

        <Input
          label="Your Name for Outreach Messages"
          type="text"
          maxLength={80}
          placeholder="e.g. Alex"
          value={senderName}
          onChange={e => setSenderName(e.target.value)}
          autoFocus
          required
        />

        <div className="rounded-xl bg-[#07130e] border border-emerald-500/20 p-3 space-y-1">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-emerald-400">
            Live Message Preview
          </span>
          <p className="text-xs text-slate-200 leading-relaxed">
            &ldquo;Hello Business! <strong className="text-emerald-300">I&apos;m {previewName}</strong> from make4yu...&rdquo;
          </p>
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          {!blocking && (
            <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={loading}>
              Cancel
            </Button>
          )}
          <Button type="submit" disabled={loading || !senderName.trim()} className={blocking ? 'w-full' : ''}>
            {loading ? (
              <><Spinner size={4} className="text-white" /> Saving…</>
            ) : blocking ? (
              'Save & Continue'
            ) : (
              'Save Name'
            )}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
