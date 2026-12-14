import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';

const activeModalStack = [];

export default function Modal({ open, onClose, title, children, size = 'md', dismissible = true }) {
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  const dismissibleRef = useRef(dismissible);

  useEffect(() => {
    onCloseRef.current = onClose;
    dismissibleRef.current = dismissible;
  }, [onClose, dismissible]);

  useEffect(() => {
    if (!open) return undefined;
    activeModalStack.push(titleId);
    document.body.style.overflow = 'hidden';

    const handler = e => {
      if (
        dismissibleRef.current &&
        e.key === 'Escape' &&
        activeModalStack[activeModalStack.length - 1] === titleId
      ) {
        onCloseRef.current?.();
      }
    };
    window.addEventListener('keydown', handler);

    return () => {
      window.removeEventListener('keydown', handler);
      const idx = activeModalStack.lastIndexOf(titleId);
      if (idx !== -1) activeModalStack.splice(idx, 1);
      if (activeModalStack.length === 0) {
        document.body.style.overflow = '';
      }
    };
  }, [open, titleId]);

  if (!open) return null;

  const widths = { sm: 'max-w-sm', md: 'max-w-lg', lg: 'max-w-2xl', xl: 'max-w-4xl' };

  return createPortal(
    <div
      className="fixed inset-0 z-[100] overflow-y-auto p-4 bg-black/80 backdrop-blur-md animate-fade-in flex min-h-screen items-center justify-center"
      onClick={e => { if (dismissible && e.target === e.currentTarget) onCloseRef.current?.(); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`bg-[#0d221a] border border-emerald-500/20 rounded-2xl w-full ${widths[size]} my-auto max-h-[90vh] flex flex-col shadow-2xl shadow-black/70 relative z-[101]`}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-emerald-500/15 shrink-0 bg-[#0a1c15]/95 rounded-t-2xl">
          <h2 id={titleId} className="text-base font-semibold text-slate-100">{title}</h2>
          {dismissible && (
            <button
              type="button"
              onClick={() => onCloseRef.current?.()}
              className="text-slate-400 hover:text-slate-200 transition-colors p-1.5 rounded-lg hover:bg-emerald-500/10"
              aria-label="Close"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          )}
        </div>
        <div className="overflow-y-auto px-6 py-4 flex-1">{children}</div>
      </div>
    </div>,
    document.body
  );
}
