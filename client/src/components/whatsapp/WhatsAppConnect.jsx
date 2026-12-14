import { useState, useEffect, useRef, useCallback } from 'react';
import toast from 'react-hot-toast';
import Button from '../ui/Button.jsx';
import Modal from '../ui/Modal.jsx';
import Spinner from '../ui/Spinner.jsx';
import useStore from '../../store/index.js';
import { getWAStatus, connectWA, disconnectWA } from '../../api/whatsapp.js';

export default function WhatsAppConnect({ onStatusChange }) {
  const [status, setStatus] = useState({ connected: false, qr: null, phoneNumber: null, connecting: false });
  const [showModal, setShowModal] = useState(false);
  const [starting, setStarting] = useState(false);
  const setWaConnected = useStore(s => s.setWaConnected);

  const mountedRef = useRef(true);
  const showModalRef = useRef(showModal);
  const onStatusChangeRef = useRef(onStatusChange);

  useEffect(() => {
    showModalRef.current = showModal;
  }, [showModal]);

  useEffect(() => {
    onStatusChangeRef.current = onStatusChange;
  }, [onStatusChange]);

  const syncConnected = useCallback((connected) => {
    const val = Boolean(connected);
    setWaConnected(val);
    onStatusChangeRef.current?.(val);
  }, [setWaConnected]);

  const fetchStatus = useCallback(async () => {
    try {
      const { data } = await getWAStatus();
      if (!mountedRef.current) return;
      setStatus(data);
      syncConnected(data.connected);
      if (data.connected && showModalRef.current) {
        toast.success(`WhatsApp connected (${data.phoneNumber})`);
        setShowModal(false);
      }
    } catch { /* silent */ }
  }, [syncConnected]);

  useEffect(() => {
    mountedRef.current = true;
    fetchStatus();
    return () => { mountedRef.current = false; };
  }, [fetchStatus]);

  // Fast 2s poll while waiting for QR scan; slow 10s poll while connected so disconnects reflect live
  useEffect(() => {
    if (!showModal && !status.connected) return undefined;
    const intervalMs = showModal && !status.connected ? 2000 : 10000;
    const timer = setInterval(fetchStatus, intervalMs);
    return () => clearInterval(timer);
  }, [showModal, status.connected, fetchStatus]);

  async function handleConnect() {
    setShowModal(true);
    setStarting(true);
    try {
      const { data } = await connectWA();
      if (!mountedRef.current) return;
      if (data) {
        setStatus(data);
        syncConnected(data.connected);
        if (data.connected) {
          toast.success(`WhatsApp connected (${data.phoneNumber})`);
          setShowModal(false);
        }
      }
    } catch (err) {
      if (mountedRef.current) {
        toast.error(err.response?.data?.error || 'Failed to start WhatsApp session');
      }
    } finally {
      if (mountedRef.current) setStarting(false);
    }
  }

  async function handleDisconnect() {
    try {
      await disconnectWA();
      if (!mountedRef.current) return;
      setStatus({ connected: false, qr: null, phoneNumber: null, connecting: false });
      syncConnected(false);
      toast.success('WhatsApp disconnected');
    } catch {
      if (mountedRef.current) toast.error('Disconnect failed');
    }
  }

  return (
    <>
      <div className="flex items-center gap-2">
        {status.connected ? (
          <>
            <span className="flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-lg bg-emerald-500/10 text-emerald-300 border border-emerald-500/20">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              WA: {status.phoneNumber || 'Connected'}
            </span>
            <button
              type="button"
              onClick={handleDisconnect}
              className="text-[10px] text-slate-500 hover:text-red-400 transition-colors p-1 rounded"
              title="Disconnect WhatsApp"
              aria-label="Disconnect WhatsApp"
            >
              ✕
            </button>
          </>
        ) : (
          <Button type="button" size="sm" variant="secondary" onClick={handleConnect}>
            📱 Connect WhatsApp
          </Button>
        )}
      </div>

      <Modal open={showModal} onClose={() => setShowModal(false)} title="Connect WhatsApp" size="sm">
        <div className="flex flex-col items-center gap-3 py-2 text-center">
          <p className="text-xs text-slate-300 leading-relaxed max-w-xs">
            Open <strong>WhatsApp</strong> on your phone → <strong>Linked Devices</strong> → <strong>Link a Device</strong> → Scan this QR code
          </p>

          {status.qr ? (
            <div className="bg-white p-2.5 rounded-xl shadow-lg border border-white/20 flex items-center justify-center my-1">
              <img
                src={status.qr}
                alt="WhatsApp QR Code"
                className="w-52 h-52 sm:w-56 sm:h-56 object-contain block"
              />
            </div>
          ) : (status.connecting || starting) ? (
            <div className="flex flex-col items-center gap-2 py-8">
              <Spinner size={8} />
              <p className="text-xs text-slate-400">Generating QR code...</p>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-2 py-6">
              <Button type="button" onClick={handleConnect}>Generate QR Code</Button>
            </div>
          )}

          <p className="text-[11px] text-slate-500 max-w-xs leading-normal">
            Session will persist across server restarts. You won't need to re-scan unless you log out.
          </p>
        </div>
      </Modal>
    </>
  );
}
