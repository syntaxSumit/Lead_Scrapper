import { useState, useRef, useEffect, useId } from 'react';
import { createPortal } from 'react-dom';
import { IconCheck } from './Icons.jsx';

export default function Select({ label, options = [], value = '', onChange, disabled = false, className = '', ...props }) {
  const labelId = useId();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0, width: 200, flip: false });
  const btnRef = useRef(null);
  const menuRef = useRef(null);

  const selected = options.find(o => String(o.value) === String(value)) || options[0];

  function updatePosition() {
    if (!btnRef.current) return;
    const r = btnRef.current.getBoundingClientRect();
    const spaceBelow = window.innerHeight - r.bottom;
    const flip = spaceBelow < 220 && r.top > spaceBelow;
    setPos({
      top: flip ? r.top - 6 : r.bottom + 6,
      left: r.left,
      width: r.width,
      flip,
    });
  }

  useEffect(() => {
    if (!open) return;
    updatePosition();

    const handleOutside = e => {
      if (btnRef.current?.contains(e.target) || menuRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    const handleKey = e => {
      if (e.key === 'Escape') setOpen(false);
    };
    const handleScroll = e => {
      if (menuRef.current?.contains(e.target)) return;
      setOpen(false);
    };

    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKey);
    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', handleScroll);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleScroll);
    };
  }, [open]);

  function handleSelect(val) {
    setOpen(false);
    onChange?.({ target: { value: val } });
  }

  return (
    <div className="flex flex-col gap-1.5">
      {label && <label id={labelId} className="text-xs font-medium text-slate-300 tracking-wide">{label}</label>}
      <button
        ref={btnRef}
        type="button"
        disabled={disabled}
        aria-labelledby={label ? labelId : undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => !disabled && setOpen(o => !o)}
        className={`input-aesthetic flex items-center justify-between gap-2 text-left w-full ${
          disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
        } ${open ? '!border-emerald-500/80 ring-2 ring-emerald-500/20' : ''} ${className}`}
        {...props}
      >
        <span className="truncate text-slate-100">{selected?.label ?? 'Select…'}</span>
        <svg
          className={`w-4 h-4 text-slate-400 shrink-0 transition-transform duration-150 ${open ? 'rotate-180 text-emerald-400' : ''}`}
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {open &&
        createPortal(
          <ul
            ref={menuRef}
            role="listbox"
            style={{
              position: 'fixed',
              top: pos.flip ? undefined : pos.top,
              bottom: pos.flip ? window.innerHeight - pos.top : undefined,
              left: pos.left,
              width: pos.width,
            }}
            className="z-[200] max-h-60 overflow-y-auto rounded-xl bg-[#0b1f17] border border-emerald-500/30 shadow-2xl shadow-black/70 p-1 text-sm animate-fade-in"
          >
            {options.map(o => {
              const isSelected = String(o.value) === String(value);
              return (
                <li
                  key={o.value}
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => handleSelect(o.value)}
                  className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg cursor-pointer transition-colors text-xs sm:text-sm ${
                    isSelected
                      ? 'bg-[#1a4335] text-emerald-200 font-medium'
                      : 'text-slate-200 hover:bg-emerald-500/15 hover:text-white'
                  }`}
                >
                  <span className="truncate">{o.label}</span>
                  {isSelected && <IconCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
                </li>
              );
            })}
          </ul>,
          document.body
        )}
    </div>
  );
}
