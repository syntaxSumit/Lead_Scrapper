import { useState, useEffect, useRef } from 'react';
import { getAuthConfig } from '../../api/auth.js';
import Spinner from '../ui/Spinner.jsx';

export default function GoogleSignInButton({ onCredential, disabled = false }) {
  const envClientId = (import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim() || null;
  const [clientId, setClientId] = useState(envClientId);
  const [loadingConfig, setLoadingConfig] = useState(!envClientId);
  const [gsiReady, setGsiReady] = useState(() => Boolean(window.google?.accounts?.id));
  const [scriptTimedOut, setScriptTimedOut] = useState(false);
  const [showSetupNote, setShowSetupNote] = useState(false);

  const btnRef = useRef(null);
  const onCredentialRef = useRef(onCredential);

  useEffect(() => {
    onCredentialRef.current = onCredential;
  }, [onCredential]);

  useEffect(() => {
    let cancelled = false;
    getAuthConfig()
      .then(res => {
        if (cancelled) return;
        const serverId = (res.data?.googleClientId || '').trim() || null;
        setClientId(serverId || envClientId);
      })
      .catch(() => {
        if (!cancelled) setClientId(envClientId);
      })
      .finally(() => {
        if (!cancelled) setLoadingConfig(false);
      });
    return () => { cancelled = true; };
  }, [envClientId]);

  useEffect(() => {
    if (!clientId || window.google?.accounts?.id) {
      if (window.google?.accounts?.id) setGsiReady(true);
      return undefined;
    }

    let elapsed = 0;
    const timer = setInterval(() => {
      if (window.google?.accounts?.id) {
        setGsiReady(true);
        clearInterval(timer);
        return;
      }
      elapsed += 150;
      if (elapsed >= 8000) {
        setScriptTimedOut(true);
        clearInterval(timer);
      }
    }, 150);

    return () => clearInterval(timer);
  }, [clientId]);

  useEffect(() => {
    if (!clientId || !gsiReady || !btnRef.current || !window.google?.accounts?.id) return;

    const container = btnRef.current;
    container.innerHTML = '';

    try {
      window.google.accounts.id.initialize({
        client_id: clientId,
        callback: response => {
          if (response?.credential) {
            onCredentialRef.current?.(response.credential);
          }
        },
      });
      const width = Math.max(240, Math.min(360, container.offsetWidth || 320));
      window.google.accounts.id.renderButton(container, {
        theme: 'filled_black',
        size: 'large',
        shape: 'pill',
        text: 'continue_with',
        width,
      });
    } catch {
      setScriptTimedOut(true);
    }
  }, [clientId, gsiReady]);

  if (loadingConfig) {
    return (
      <div className="h-[42px] rounded-xl bg-[#0b1c15] border border-emerald-500/15 flex items-center justify-center gap-2 text-xs text-slate-400">
        <Spinner size={4} /> Checking Gmail sign-in…
      </div>
    );
  }

  if (!clientId) {
    return (
      <div className="space-y-2">
        <button
          type="button"
          onClick={() => setShowSetupNote(v => !v)}
          disabled={disabled}
          className="w-full h-[42px] rounded-xl bg-[#0b1c15] hover:bg-[#122c22] border border-emerald-500/20 hover:border-emerald-500/40 text-xs font-medium text-slate-200 flex items-center justify-center gap-2.5 transition-colors disabled:opacity-50"
        >
          <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
            <path fill="#EA4335" d="M12 10.2v3.9h5.5c-.24 1.25-.96 2.31-2.04 3.02l3.3 2.56c1.92-1.77 3.04-4.38 3.04-7.48 0-.72-.06-1.41-.19-2.08H12z" />
            <path fill="#34A853" d="M12 22c2.75 0 5.06-.91 6.75-2.46l-3.3-2.56c-.91.61-2.08.97-3.45.97-2.65 0-4.9-1.79-5.7-4.2H2.89v2.64A9.99 9.99 0 0 0 12 22z" />
            <path fill="#4A90E2" d="M6.3 13.75a5.98 5.98 0 0 1 0-3.5V7.61H2.89a10.01 10.01 0 0 0 0 8.78l3.41-2.64z" />
            <path fill="#FBBC05" d="M12 6.05c1.5 0 2.84.51 3.9 1.52l2.92-2.92C17.05 2.99 14.74 2 12 2 8.09 2 4.71 4.24 2.89 7.61l3.41 2.64c.8-2.41 3.05-4.2 5.7-4.2z" />
          </svg>
          <span>Continue with Gmail</span>
          <span className="text-[10px] text-amber-300 bg-amber-500/10 border border-amber-500/25 px-1.5 py-0.5 rounded">
            Setup needed
          </span>
        </button>
        {showSetupNote && (
          <p className="text-[11px] text-slate-300 bg-[#0b1c15] border border-amber-500/25 rounded-xl p-2.5 leading-relaxed">
            Set <code className="text-emerald-300 font-mono">GOOGLE_CLIENT_ID</code> in{' '}
            <code className="text-emerald-300 font-mono">server/.env</code> to enable Google / Gmail Sign-In.
          </p>
        )}
      </div>
    );
  }

  if (scriptTimedOut) {
    return (
      <div className="text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/25 rounded-xl p-2.5 text-center">
        Could not load Google Sign-In script (check network or ad-blocker), or use email/password above.
      </div>
    );
  }

  return (
    <div className={`relative flex justify-center ${disabled ? 'pointer-events-none opacity-60' : ''}`}>
      <div ref={btnRef} className="min-h-[42px] flex items-center justify-center w-full" />
      {!gsiReady && (
        <div className="h-[42px] w-full rounded-xl bg-[#0b1c15] border border-emerald-500/15 flex items-center justify-center gap-2 text-xs text-slate-400">
          <Spinner size={4} /> Loading Google Sign-In…
        </div>
      )}
    </div>
  );
}
