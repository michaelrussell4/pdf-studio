import { useId, type CSSProperties } from 'react';

interface RangeSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  displayValue: string;
  disabled?: boolean;
  onChange: (value: number) => void;
}

export function RangeSlider({
  label,
  value,
  min,
  max,
  step = 1,
  displayValue,
  disabled = false,
  onChange,
}: RangeSliderProps) {
  const id = useId();

  const style = {
    '--control-value': String(value),
    '--attr-min': String(min),
    '--attr-max': String(max),
  } as CSSProperties;

  return (
    <div className="space-y-1 text-xs">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="font-medium" style={{ color: 'var(--text-sub)' }}>
          {label}
        </label>
        <span
          className="rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums"
          style={{ backgroundColor: 'var(--bg-subtle)', color: disabled ? 'var(--text-dim)' : 'var(--text-main)' }}
        >
          {displayValue}
        </span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-valuetext={displayValue}
        onChange={(e) => onChange(Number(e.target.value))}
        className="studio-range"
        style={style}
      />
    </div>
  );
}
