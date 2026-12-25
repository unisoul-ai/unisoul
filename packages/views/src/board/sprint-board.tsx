'use client';

import { useId, type JSX } from 'react';
import type {
  SprintView,
  SprintViewColumn,
  SprintViewEmptyReason,
  SprintViewSprintLabel,
  SprintViewTask,
} from '../contract.js';
import { useViewHost, ViewHostProvider, ViewLink, type ViewHost } from '../host.js';
import { Badge, PriorityLabel } from '../primitives/badge.js';
import { Card, type CardDetail } from '../primitives/card.js';
import { EmptyState, ErrorState, LoadingState } from '../primitives/state.js';
import { usbTokenStyle } from '../tokens.js';
import {
  formatAge,
  formatCount,
  formatDay,
  formatTimestamp,
  taskCount,
  type FormatOptions,
} from './format.js';

/** A board read longer ago than this is marked as possibly out of date. */
export const SPRINT_BOARD_STALE_AFTER_MS = 5 * 60_000;

export interface SprintBoardProps {
  /** The board to show. `null` while it loads, or when it could not be read (see `error`). */
  view: SprintView | null;
  /**
   * What went wrong, in words a person can read. With no `view` the board shows
   * the error on its own; with a `view` it keeps the last board and marks it
   * as out of date.
   */
  error?: string | null;
  /** Called when the reader asks for a fresh board. Leave out to hide the button. */
  onRefresh?: () => void;
  /** True while a fresh board is being read. */
  refreshing?: boolean;
  /**
   * Called with a task's link instead of following it, for hosts that open
   * links themselves (a sandboxed frame cannot). Default: the host's.
   */
  onOpenLink?: (url: string) => void;
  /** The time to measure staleness from. Default: now. */
  now?: Date | number;
  /** Age after which the board is marked out of date. `null` turns it off. */
  staleAfterMs?: number | null;
  /** Forces light or dark. Default: the host's, else the reader's system setting. */
  theme?: 'light' | 'dark';
  /** BCP 47 locale for dates and numbers. Default: the host's. */
  locale?: string;
  /** IANA time zone for the "as of" time. Default: the host's. */
  timeZone?: string;
  /** Heading level of the board title. Column headings are one below. Default 2. */
  headingLevel?: 1 | 2 | 3 | 4 | 5;
}

const SPRINT_LABELS: Readonly<Record<SprintViewSprintLabel, string>> = {
  current: 'Current',
  next: 'Next',
  future: 'Future',
  done: 'Done',
};

const EMPTY_TEXT: Readonly<Record<SprintViewEmptyReason, { title: string; body: string }>> = {
  no_active_sprint: {
    title: 'No active sprint',
    body: 'No sprint is in progress. When one starts, its board shows here.',
  },
  sprint_empty: {
    title: 'No tasks in this sprint',
    body: 'Tasks added to the sprint show here, grouped by status.',
  },
  not_found: {
    title: 'Sprint not found',
    body: 'The sprint you asked for could not be found.',
  },
};

type HeadingTag = 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
const headingTag = (level: number): HeadingTag =>
  `h${Math.min(Math.max(Math.trunc(level), 1), 6)}` as HeadingTag;

/**
 * A read-only sprint board over a SprintView v1: the sprint, its status
 * columns with counts for the whole sprint, and the task cards the view
 * carries. Props win over the host it is shown in (see `ViewHost`). Style it
 * with the package stylesheet.
 */
export function SprintBoard(props: SprintBoardProps): JSX.Element {
  const {
    view,
    error = null,
    onRefresh,
    refreshing = false,
    onOpenLink,
    now = Date.now(),
    staleAfterMs = SPRINT_BOARD_STALE_AFTER_MS,
    headingLevel = 2,
  } = props;
  const outer = useViewHost();
  const theme = props.theme ?? outer.theme;
  const locale = props.locale ?? outer.locale;
  const timeZone = props.timeZone ?? outer.timeZone;
  const host: ViewHost = onOpenLink
    ? {
        ...outer,
        onLinkClick: (url, event) => {
          event.preventDefault();
          onOpenLink(url);
        },
      }
    : outer;
  const titleId = useId();
  const format: FormatOptions = { locale, timeZone };
  const Title = headingTag(headingLevel);
  const sprint = view?.sprint ?? null;
  const emptyReason: SprintViewEmptyReason | null = view
    ? (view.emptyReason ?? (sprint ? null : 'no_active_sprint'))
    : null;

  const age = view ? new Date(now).getTime() - Date.parse(view.asOf) : 0;
  const stale = view !== null && (error !== null || (staleAfterMs !== null && age > staleAfterMs));
  const shown = view ? view.columns.reduce((sum, column) => sum + column.tasks.length, 0) : 0;

  return (
    <section
      className="usb"
      data-theme={theme}
      style={usbTokenStyle(outer.tokens)}
      aria-labelledby={titleId}
      aria-busy={refreshing}
    >
      <header className="usb-header">
        <div className="usb-heading">
          <Title className="usb-title" id={titleId}>
            {sprint ? sprint.name : 'Sprint board'}
          </Title>
          {sprint ? (
            <Badge tone={sprint.label === 'current' ? 'info' : 'neutral'} prefix="Sprint status">
              {SPRINT_LABELS[sprint.label]}
            </Badge>
          ) : null}
        </div>
        {sprint && (sprint.startsOn || sprint.endsOn) ? (
          <p className="usb-dates">
            <SprintDates startsOn={sprint.startsOn} endsOn={sprint.endsOn} format={format} />
          </p>
        ) : null}
        {sprint?.goal ? (
          <p className="usb-goal">
            <span className="usb-label">Goal</span> {sprint.goal}
          </p>
        ) : null}
        {view?.project ? (
          <p className="usb-project">
            <span className="usb-label">Project</span> {view.project.title}
            {view.project.ref ? <span className="usb-ref"> {view.project.ref}</span> : null}
            <span className="usb-muted">
              {' '}
              Only this project's tasks are listed. Counts cover the whole sprint.
            </span>
          </p>
        ) : null}
        <div className="usb-meta">
          {view ? (
            <p className="usb-asof">
              {sprint ? <>{taskCount(view.totals.all, format)} · </> : null}
              As of <time dateTime={view.asOf}>{formatTimestamp(view.asOf, format)}</time>
            </p>
          ) : null}
          {onRefresh ? (
            <button type="button" className="usb-button" onClick={onRefresh} disabled={refreshing}>
              {refreshing ? 'Refreshing…' : 'Refresh'}
            </button>
          ) : null}
        </div>
      </header>

      {view && error ? (
        <p className="usb-notice" data-kind="error" role="alert">
          <strong>Could not refresh the board.</strong> {error}
        </p>
      ) : null}
      {stale ? (
        <p className="usb-notice" data-kind="stale" role="status">
          <strong>This board may be out of date.</strong> It was read {formatAge(Math.max(age, 0))}.
          {onRefresh ? ' Refresh to see the latest.' : ''}
        </p>
      ) : null}
      {view?.truncated ? (
        <p className="usb-notice" data-kind="truncated" role="status">
          <strong>Not every task is listed.</strong> This sprint has more tasks than the board can
          carry{view.limit !== null ? ` (${formatCount(view.limit, format)} at most)` : ''}. Showing{' '}
          {formatCount(shown, format)} of {taskCount(view.totals.all, format)}. The counts are for
          the whole sprint.
        </p>
      ) : null}

      {view === null ? (
        error ? (
          <ErrorState title="The sprint board could not be shown">{error}</ErrorState>
        ) : (
          <LoadingState title="Loading the sprint board…" />
        )
      ) : emptyReason ? (
        <EmptyState kind={emptyReason} title={EMPTY_TEXT[emptyReason].title}>
          {EMPTY_TEXT[emptyReason].body}
        </EmptyState>
      ) : (
        <ViewHostProvider host={host}>
          {/* A scrolling region must be reachable by keyboard, so it takes focus. */}
          <div className="usb-columns" role="group" aria-label="Board columns" tabIndex={0}>
            {view.columns.map((column) => (
              <BoardColumn
                key={column.status}
                column={column}
                headingLevel={headingLevel + 1}
                format={format}
              />
            ))}
          </div>
        </ViewHostProvider>
      )}
    </section>
  );
}

function SprintDates(props: {
  startsOn: string | null;
  endsOn: string | null;
  format: FormatOptions;
}): JSX.Element {
  const { startsOn, endsOn, format } = props;
  const day = (value: string) => <time dateTime={value}>{formatDay(value, format)}</time>;
  if (startsOn && endsOn) {
    return (
      <>
        {day(startsOn)} to {day(endsOn)}
      </>
    );
  }
  if (startsOn) return <>Starts {day(startsOn)}</>;
  return <>Ends {day(endsOn ?? '')}</>;
}

function BoardColumn(props: {
  column: SprintViewColumn;
  headingLevel: number;
  format: FormatOptions;
}): JSX.Element {
  const { column, headingLevel, format } = props;
  const headingId = useId();
  const Heading = headingTag(headingLevel);
  const listed = column.tasks.length;
  return (
    <section
      className="usb-column"
      data-status={column.status}
      data-category={column.category}
      aria-labelledby={headingId}
    >
      <Heading className="usb-column-title" id={headingId}>
        {column.label}
        <span className="usb-count" aria-hidden="true">
          {formatCount(column.count, format)}
        </span>
        <span className="usb-vh">, {taskCount(column.count, format)}</span>
      </Heading>
      {listed > 0 ? (
        <ul className="usb-tasks">
          {column.tasks.map((task) => (
            <TaskCard key={task.id} task={task} />
          ))}
        </ul>
      ) : (
        <p className="usb-none">{column.count > 0 ? 'None listed' : 'No tasks'}</p>
      )}
      {column.count > listed ? (
        <p className="usb-more">
          Showing {formatCount(listed, format)} of {formatCount(column.count, format)}
        </p>
      ) : null}
    </section>
  );
}

function TaskCard({ task }: { task: SprintViewTask }): JSX.Element {
  const details: CardDetail[] = [];
  if (task.assignee) details.push({ label: 'Assignee', value: task.assignee.name });
  if (task.area) details.push({ label: 'Area', value: task.area });
  if (task.project) details.push({ label: 'Project', value: task.project.title });
  return (
    <Card
      as="li"
      reference={task.ref}
      label={task.priority ? <PriorityLabel priority={task.priority} /> : null}
      title={<ViewLink href={task.url}>{task.title}</ViewLink>}
      details={details}
    />
  );
}
