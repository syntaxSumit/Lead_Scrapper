import { useState, useEffect, useRef, useCallback } from 'react';
import toast from 'react-hot-toast';
import { startFullAudit, getFullAuditStatus, stopFullAudit } from '../api/analyze';

const POLL_INTERVAL_MS = 1500;
const PROGRESS_REFRESH_MS = 3000;

export function useFullAudit({ onRefresh } = {}) {
  const [status, setStatus] = useState(null);
  const [language, setLanguage] = useState('english');
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [dismissedKey, setDismissedKey] = useState(null);

  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const pollSeqRef = useRef(0);
  const wasRunningRef = useRef(false);
  const lastCompletedRef = useRef(0);
  const lastRefreshAtRef = useRef(0);
  const timerIdRef = useRef(null);
  const onRefreshRef = useRef(onRefresh);

  useEffect(() => {
    onRefreshRef.current = onRefresh;
  }, [onRefresh]);

  const fetchStatus = useCallback(async ({ allowCompletion = false } = {}) => {
    if (inFlightRef.current) return null;
    inFlightRef.current = true;
    const reqSeq = ++pollSeqRef.current;

    try {
      const { data } = await getFullAuditStatus();
      if (!mountedRef.current || reqSeq !== pollSeqRef.current) return null;
      const next = data?.state ?? data;
      if (!next) return null;

      setStatus(next);

      if (next.running) {
        setDismissedKey(null);
        wasRunningRef.current = true;
        const completed = next.completed ?? 0;
        const now = Date.now();
        if (completed > lastCompletedRef.current && now - lastRefreshAtRef.current >= PROGRESS_REFRESH_MS) {
          lastCompletedRef.current = completed;
          lastRefreshAtRef.current = now;
          onRefreshRef.current?.();
        }
      } else if (allowCompletion && wasRunningRef.current) {
        wasRunningRef.current = false;
        lastCompletedRef.current = next.completed ?? 0;
        onRefreshRef.current?.();
        if (next.error) {
          toast.error(next.error);
        } else {
          toast.success(
            `Audited ${next.succeeded ?? 0}, Pitches ready ${next.pitched ?? 0}, Failed ${next.failed ?? 0}`
          );
        }
      }

      return next;
    } catch {
      return null;
    } finally {
      inFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    fetchStatus({ allowCompletion: false });
    return () => {
      mountedRef.current = false;
      if (timerIdRef.current) {
        clearTimeout(timerIdRef.current);
        timerIdRef.current = null;
      }
    };
  }, [fetchStatus]);

  useEffect(() => {
    if (!status?.running) return undefined;
    let cancelled = false;

    const tick = async () => {
      const next = await fetchStatus({ allowCompletion: true });
      if (!cancelled && mountedRef.current && next?.running) {
        timerIdRef.current = setTimeout(tick, POLL_INTERVAL_MS);
      }
    };

    timerIdRef.current = setTimeout(tick, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      if (timerIdRef.current) {
        clearTimeout(timerIdRef.current);
        timerIdRef.current = null;
      }
    };
  }, [status?.running, fetchStatus]);

  const start = useCallback(async (payload = {}) => {
    if (starting || status?.running) return null;
    setStarting(true);
    setDismissedKey(null);
    pollSeqRef.current += 1;

    try {
      const reqPayload = {
        language: payload.language || language,
        skipAudited: payload.skipAudited !== false,
        includePageSpeed: Boolean(payload.includePageSpeed),
        ...(Array.isArray(payload.leadIds) && payload.leadIds.length > 0 ? { leadIds: payload.leadIds } : {}),
        ...(payload.senderName ? { senderName: payload.senderName } : {}),
      };
      const { data } = await startFullAudit(reqPayload);
      if (!mountedRef.current) return null;
      const initial = data?.state ?? data;
      lastCompletedRef.current = initial?.completed ?? 0;
      lastRefreshAtRef.current = Date.now();
      wasRunningRef.current = Boolean(initial?.running ?? true);
      setStatus(initial);
      toast.success(`Full audit started (${initial?.total || reqPayload.leadIds?.length || 'all'} leads)`);
      return initial;
    } catch (err) {
      if (mountedRef.current) {
        toast.error(err.response?.data?.error || 'Could not start Full Audit');
        if (err.response?.status === 409) {
          fetchStatus({ allowCompletion: false });
        }
      }
      return null;
    } finally {
      if (mountedRef.current) setStarting(false);
    }
  }, [starting, status?.running, language, fetchStatus]);

  const stop = useCallback(async () => {
    if (stopping || !status?.running) return;
    setStopping(true);
    try {
      const { data } = await stopFullAudit();
      if (!mountedRef.current) return;
      const next = data?.state ?? data;
      if (next) setStatus(next);
      toast.success('Stopping full audit after current lead…');
    } catch (err) {
      if (mountedRef.current) {
        toast.error(err.response?.data?.error || 'Could not stop full audit');
      }
    } finally {
      if (mountedRef.current) setStopping(false);
    }
  }, [stopping, status?.running]);

  const currentRunKey = status?.finishedAt || status?.startedAt || 'done';
  const showBanner = Boolean(
    status && (status.running || ((status.total > 0 || status.error) && dismissedKey !== currentRunKey))
  );

  const dismiss = useCallback(() => {
    setDismissedKey(currentRunKey);
  }, [currentRunKey]);

  return {
    status,
    language,
    setLanguage,
    starting,
    stopping,
    showBanner,
    start,
    stop,
    dismiss,
  };
}
