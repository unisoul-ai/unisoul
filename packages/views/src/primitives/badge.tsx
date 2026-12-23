import type { JSX, ReactNode } from 'react';
import {
  SPRINT_VIEW_STATUS_LABELS,
  type SprintViewPriority,
  type SprintViewStatus,
} from '../contract.js';

export type BadgeTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export interface BadgeProps {
  children: ReactNode;
  /** Default `neutral`. Colour only: the text must carry the meaning. */
  tone?: BadgeTone;
  /** Read before the text by screen readers, e.g. `Sprint status`. */
  prefix?: string;
}

/** A small rounded label. */
export function Badge({ children, tone = 'neutral', prefix }: BadgeProps): JSX.Element {
  return (
    <span className="usb-badge" data-tone={tone}>
      <Prefix text={prefix} />
      {children}
    </span>
  );
}

export interface StatusBadgeProps {
  status: SprintViewStatus;
  /** Default: the status's own label, e.g. `In progress`. */
  label?: string;
  /** Read before the label by screen readers. Default `Status`. `''` for none. */
  prefix?: string;
}

/** A task status: a coloured dot and its label. */
export function StatusBadge({ status, label, prefix = 'Status' }: StatusBadgeProps): JSX.Element {
  return (
    <span className="usb-badge usb-status" data-status={status}>
      <Prefix text={prefix} />
      {label ?? SPRINT_VIEW_STATUS_LABELS[status]}
    </span>
  );
}

/** The label for each priority. */
export const PRIORITY_LABELS: Readonly<Record<SprintViewPriority, string>> = {
  urgent: 'Urgent',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
};

export interface PriorityLabelProps {
  priority: SprintViewPriority;
  /** Default: the priority's own label, e.g. `High`. */
  label?: string;
  /** Read before the label by screen readers. Default `Priority`. `''` for none. */
  prefix?: string;
}

/** A task priority: a coloured dot and its label. */
export function PriorityLabel(props: PriorityLabelProps): JSX.Element {
  const { priority, label, prefix = 'Priority' } = props;
  return (
    <span className="usb-priority" data-priority={priority}>
      <Prefix text={prefix} />
      {label ?? PRIORITY_LABELS[priority]}
    </span>
  );
}

function Prefix({ text }: { text: string | undefined }): JSX.Element | null {
  return text ? <span className="usb-vh">{`${text}: `}</span> : null;
}
