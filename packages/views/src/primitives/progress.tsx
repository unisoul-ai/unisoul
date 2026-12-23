import type { JSX } from 'react';
import { formatCount } from '../board/format.js';

export interface ProgressProps {
  /** What is being measured, e.g. `Tasks done`. */
  label: string;
  /** How many are done. Kept between 0 and `max`. */
  value: number;
  /** How many there are. */
  max: number;
  /** `bar` shows the label, counts and a bar; `counts` leaves the bar out. Default `bar`. */
  variant?: 'bar' | 'counts';
  /** BCP 47 locale for the numbers. */
  locale?: string;
}

const count = (value: number): number => (Number.isFinite(value) && value > 0 ? value : 0);

/** How far along something is: `3 of 8`, with or without a bar. */
export function Progress(props: ProgressProps): JSX.Element {
  const { label, variant = 'bar', locale } = props;
  const max = count(props.max);
  const value = Math.min(count(props.value), max);
  const text = `${formatCount(value, { locale })} of ${formatCount(max, { locale })}`;
  const percent = max === 0 ? 0 : (value / max) * 100;
  if (variant === 'counts') {
    return (
      <p className="usb-progress-text">
        <span>{label}</span> <span className="usb-progress-counts">{text}</span>
      </p>
    );
  }
  return (
    <div className="usb-progress">
      {/* The bar says the same to screen readers, so the text is not read twice. */}
      <p className="usb-progress-text" aria-hidden="true">
        <span>{label}</span> <span className="usb-progress-counts">{text}</span>
      </p>
      <div
        className="usb-progress-track"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(percent)}
        aria-valuetext={text}
      >
        <div className="usb-progress-fill" style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}
