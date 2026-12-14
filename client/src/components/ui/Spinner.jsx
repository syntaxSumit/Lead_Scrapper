const SIZE_CLASSES = {
  3: 'w-3 h-3',
  4: 'w-4 h-4',
  5: 'w-5 h-5',
  6: 'w-6 h-6',
  8: 'w-8 h-8',
};

export default function Spinner({ size = 5, className = '' }) {
  const sizeCls = SIZE_CLASSES[size] || 'w-5 h-5';
  const hasColor = /\btext-/.test(className);
  const colorCls = hasColor ? '' : 'text-emerald-400';

  return (
    <svg
      className={`animate-spin ${sizeCls} ${colorCls} ${className}`.trim()}
      fill="none"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
    </svg>
  );
}
