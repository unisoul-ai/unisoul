import type { JSX, ReactNode } from 'react';
import {
  SPRINT_VIEW_STATUS_LABELS,
  type SprintViewDefaultStatus,
  type SprintViewPriority,
  type SprintViewStatus,
  type SprintViewStatusCategory,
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
  /** Default: a default status's own label, e.g. `In progress`, else the status as it is. */
  label?: string;
  /** Colours the dot of a status a project defines. */
  category?: SprintViewStatusCategory;
  /** A `BadgeTone` colours the dot, over the category. Any other text has no effect. */
  tone?: string;
  /** Read before the label by screen readers. Default `Status`. `''` for none. */
  prefix?: string;
}

const isDefault = (status: string): status is SprintViewDefaultStatus =>
  Object.hasOwn(SPRINT_VIEW_STATUS_LABELS, status);

/** A task status: a coloured dot and its label. */
export function StatusBadge(props: StatusBadgeProps): JSX.Element {
  const { status, label, category, tone, prefix = 'Status' } = props;
  return (
    <span
      className="usb-badge usb-status"
      data-status={status}
      data-category={category}
      data-dot={tone}
    >
      <Prefix text={prefix} />
      {label ?? (isDefault(status) ? SPRINT_VIEW_STATUS_LABELS[status] : status)}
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
