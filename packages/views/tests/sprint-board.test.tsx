// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SPRINT_VIEW_STATUS_LABELS, toSprintView, type SprintView } from '../src/index.js';
import { SPRINT_BOARD_CSS, SprintBoard, type SprintBoardProps } from '../src/react.js';
import { expectNoAxeViolations } from './axe.js';
import { AS_OF, NOW, board, fullView, task } from './fixtures.js';

afterEach(cleanup);

const FORMAT = { locale: 'en-GB', timeZone: 'UTC' } as const;

function show(view: SprintView | null, props: Partial<SprintBoardProps> = {}) {
  return render(
    <main>
      <SprintBoard view={view} now={NOW} {...FORMAT} {...props} />
    </main>,
  );
}

const column = (label: string) => screen.getByRole('region', { name: new RegExp(`^${label}`) });

describe('SprintBoard', () => {
  it('shows the sprint header', () => {
    show(fullView());
    expect(screen.getByRole('heading', { level: 2, name: 'Sprint 1' })).toBeTruthy();
    expect(screen.getByText('Current')).toBeTruthy();
    expect(screen.getByText('14 Dec 2026').getAttribute('datetime')).toBe('2026-12-14');
    expect(screen.getByText('28 Dec 2026').getAttribute('datetime')).toBe('2026-12-28');
    expect(screen.getByText(/Ship the board/)).toBeTruthy();
    expect(document.querySelector('.usb-project')).toBeNull();
  });

  it('shows when the board was read', () => {
    show(fullView());
    const time = screen.getByText('21 Dec 2026, 04:00 UTC');
    expect(time.tagName).toBe('TIME');
    expect(time.getAttribute('datetime')).toBe(AS_OF);
    expect(screen.getByText(/4 tasks/)).toBeTruthy();
  });

  it('shows six columns in board order, each a labelled region with a heading', () => {
    show(fullView());
    const headings = screen.getAllByRole('heading', { level: 3 });
    expect(headings.map((heading) => heading.textContent)).toEqual([
      'Not started1, 1 task',
      'In progress2, 2 tasks',
      'Waiting0, 0 tasks',
      'On hold0, 0 tasks',
      'Done1, 1 task',
      'Archived0, 0 tasks',
    ]);
    for (const label of Object.values(SPRINT_VIEW_STATUS_LABELS))
      expect(column(label)).toBeTruthy();
    expect(within(column('In progress')).getAllByRole('listitem')).toHaveLength(2);
    expect(within(column('Waiting')).getByText('No tasks')).toBeTruthy();
  });

  it('shows a task card with ref, title, priority, assignee, area and project', () => {
    show(fullView());
    const card = within(column('Not started')).getByRole('listitem');
    expect(within(card).getByText('DEV-1')).toBeTruthy();
    expect(within(card).getByText('High').textContent).toBe('Priority: High');
    expect(within(card).getByText('Cody')).toBeTruthy();
    expect(within(card).getByText('Engineering')).toBeTruthy();
    expect(within(card).getByText('Development')).toBeTruthy();
    expect(
      within(card)
        .getAllByRole('term')
        .map((term) => term.textContent),
    ).toEqual(['Assignee', 'Area', 'Project']);
  });

  it('links a task title to its url, and leaves a task with no url as text', () => {
    show(fullView());
    const link = screen.getByRole('link', { name: 'Task 1' });
    expect(link.getAttribute('href')).toBe('https://example.com/tasks/1');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(screen.getByText('Task 2').tagName).toBe('P');
  });

  it('does not link a url that is not http or https', () => {
    const view = toSprintView(
      board({
        columns: [
          {
            status: 'not_started',
            tasks: [task('1', 'not_started', { url: 'javascript:alert(1)' })],
          },
        ],
      }),
      { asOf: AS_OF },
    );
    show(view);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('Task 1')).toBeTruthy();
  });

  it('hands a link to onOpenLink instead of following it', () => {
    const onOpenLink = vi.fn();
    show(fullView(), { onOpenLink });
    const followed = fireEvent.click(screen.getByRole('link', { name: 'Task 1' }));
    expect(followed).toBe(false);
    expect(onOpenLink).toHaveBeenCalledWith('https://example.com/tasks/1');
  });

  it('renders the count, not the number of tasks listed', () => {
    const view = toSprintView(
      board({
        sprint: {
          ...board().sprint,
          counts: {
            total: 40,
            byStatus: { not_started: 12, in_progress: 20, waiting: 3, done: 5 },
          },
        },
      }),
      { asOf: AS_OF },
    );
    show(view);
    const started = column('In progress');
    expect(within(started).getByRole('heading').textContent).toBe('In progress20, 20 tasks');
    expect(within(started).getAllByRole('listitem')).toHaveLength(2);
    expect(within(started).getByText('Showing 2 of 20')).toBeTruthy();
    // Tasks in the sprint, none of them carried by the view.
    const waiting = column('Waiting');
    expect(within(waiting).getByRole('heading').textContent).toBe('Waiting3, 3 tasks');
    expect(within(waiting).getByText('None listed')).toBeTruthy();
    expect(within(waiting).getByText('Showing 0 of 3')).toBeTruthy();
    // A column that lists every task says nothing more.
    expect(within(column('On hold')).queryByText(/Showing/)).toBeNull();
    expect(screen.getByText(/40 tasks ·/)).toBeTruthy();
  });

  it('says so when the board is truncated', () => {
    const view = toSprintView(
      board({
        sprint: { ...board().sprint, counts: { total: 1200, byStatus: { in_progress: 1200 } } },
        tasksTruncated: true,
      }),
      { asOf: AS_OF, limit: 500 },
    );
    show(view);
    const notice = screen.getByText('Not every task is listed.').closest('p');
    expect(notice?.getAttribute('role')).toBe('status');
    expect(notice?.textContent).toContain('(500 at most)');
    expect(notice?.textContent).toContain('Showing 4 of 1,200 tasks');
  });

  it('has no truncation notice on a complete board', () => {
    show(fullView());
    expect(screen.queryByText('Not every task is listed.')).toBeNull();
  });

  it('names the project a board is filtered to', () => {
    const view = toSprintView(board(), {
      asOf: AS_OF,
      project: { id: 'p1', title: 'Visualisation Engine', ref: '#306' },
    });
    const { container } = show(view);
    const line = container.querySelector('.usb-project');
    expect(line?.textContent).toContain('Visualisation Engine');
    expect(line?.textContent).toContain('#306');
    expect(line?.textContent).toContain('Counts cover the whole sprint.');
  });

  describe('empty states', () => {
    it('no active sprint', () => {
      show(toSprintView(null, { asOf: AS_OF }));
      expect(screen.getByRole('heading', { level: 2, name: 'Sprint board' })).toBeTruthy();
      expect(screen.getByText('No active sprint')).toBeTruthy();
      expect(screen.queryByRole('group', { name: 'Board columns' })).toBeNull();
      expect(screen.getByText('21 Dec 2026, 04:00 UTC')).toBeTruthy();
    });

    it('sprint not found', () => {
      show(toSprintView(null, { asOf: AS_OF, missing: 'not_found' }));
      expect(screen.getByText('Sprint not found')).toBeTruthy();
      expect(screen.queryByRole('group', { name: 'Board columns' })).toBeNull();
    });

    it('a sprint with no tasks keeps its header', () => {
      const empty = board({
        sprint: { ...board().sprint, counts: { total: 0, byStatus: {} } },
        columns: [],
      });
      show(toSprintView(empty, { asOf: AS_OF }));
      expect(screen.getByRole('heading', { level: 2, name: 'Sprint 1' })).toBeTruthy();
      expect(screen.getByText('No tasks in this sprint')).toBeTruthy();
      expect(screen.queryByRole('group', { name: 'Board columns' })).toBeNull();
    });
  });

  describe('loading and error states', () => {
    it('shows a loading status with no view and no error', () => {
      show(null);
      expect(screen.getByRole('status').textContent).toBe('Loading the sprint board…');
    });

    it('shows the error on its own when there is no board', () => {
      show(null, { error: 'The board data was missing.' });
      const alert = screen.getByRole('alert');
      expect(alert.textContent).toContain('The sprint board could not be shown');
      expect(alert.textContent).toContain('The board data was missing.');
      expect(screen.queryByRole('group', { name: 'Board columns' })).toBeNull();
    });

    it('keeps the last board and marks it out of date when a refresh fails', () => {
      show(fullView(), { error: 'The board could not be read again.' });
      expect(screen.getByRole('alert').textContent).toContain('Could not refresh the board.');
      expect(screen.getByText('This board may be out of date.')).toBeTruthy();
      expect(screen.getByRole('group', { name: 'Board columns' })).toBeTruthy();
    });
  });

  describe('stale state', () => {
    const later = Date.parse('2026-12-21T04:12:30.000Z');

    it('marks an old board as possibly out of date, with its age', () => {
      show(fullView(), { now: later });
      const notice = screen.getByText('This board may be out of date.').closest('p');
      expect(notice?.getAttribute('role')).toBe('status');
      expect(notice?.textContent).toContain('It was read 12 minutes ago.');
    });

    it('does not mark a fresh board', () => {
      show(fullView());
      expect(screen.queryByText('This board may be out of date.')).toBeNull();
    });

    it('can be turned off, or given another age', () => {
      const { unmount } = show(fullView(), { now: later, staleAfterMs: null });
      expect(screen.queryByText('This board may be out of date.')).toBeNull();
      unmount();
      show(fullView(), { now: NOW, staleAfterMs: 30_000 });
      expect(screen.getByText('This board may be out of date.')).toBeTruthy();
    });
  });

  describe('refresh', () => {
    it('has no button without onRefresh: the board has no other controls', () => {
      show(fullView());
      expect(screen.queryByRole('button')).toBeNull();
    });

    it('calls onRefresh', () => {
      const onRefresh = vi.fn();
      show(fullView(), { onRefresh });
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      expect(onRefresh).toHaveBeenCalledTimes(1);
    });

    it('is disabled and marks the board busy while refreshing', () => {
      const { container } = show(fullView(), { onRefresh: () => undefined, refreshing: true });
      const button = screen.getByRole('button', { name: 'Refreshing…' });
      expect((button as HTMLButtonElement).disabled).toBe(true);
      expect(container.querySelector('.usb')?.getAttribute('aria-busy')).toBe('true');
    });
  });

  it('can be reached by keyboard: the column strip and every control take focus', () => {
    show(fullView(), { onRefresh: () => undefined });
    expect(screen.getByRole('group', { name: 'Board columns' }).getAttribute('tabindex')).toBe('0');
    expect(screen.getByRole('button', { name: 'Refresh' }).getAttribute('tabindex')).toBeNull();
    expect(screen.getByRole('link', { name: 'Task 1' }).getAttribute('tabindex')).toBeNull();
  });

  it('takes a theme and a heading level', () => {
    const { container } = show(fullView(), { theme: 'dark', headingLevel: 1 });
    expect(container.querySelector('.usb')?.getAttribute('data-theme')).toBe('dark');
    expect(screen.getByRole('heading', { level: 1, name: 'Sprint 1' })).toBeTruthy();
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(6);
  });

  it('follows the system theme when none is given', () => {
    const { container } = show(fullView());
    expect(container.querySelector('.usb')?.hasAttribute('data-theme')).toBe(false);
  });

  it('survives a locale or time zone the runtime does not know', () => {
    show(fullView(), { locale: 'not a locale', timeZone: 'Nowhere/Nothing' });
    expect(screen.getByRole('heading', { level: 2, name: 'Sprint 1' })).toBeTruthy();
  });
});

describe('SprintBoard accessibility (axe)', () => {
  const truncated = toSprintView(
    board({
      sprint: { ...board().sprint, counts: { total: 1200, byStatus: { in_progress: 1200 } } },
      tasksTruncated: true,
    }),
    { asOf: AS_OF, limit: 500, project: { id: 'p1', title: 'Development', ref: '#1' } },
  );
  const cases: Array<[string, SprintView | null, Partial<SprintBoardProps>]> = [
    ['a full board', fullView(), { onRefresh: () => undefined }],
    ['a dark board', fullView(), { theme: 'dark' }],
    ['a truncated, filtered board', truncated, {}],
    [
      'a stale board after a failed refresh',
      fullView(),
      { error: 'It failed.', onRefresh: () => undefined },
    ],
    ['no active sprint', toSprintView(null, { asOf: AS_OF }), {}],
    ['sprint not found', toSprintView(null, { asOf: AS_OF, missing: 'not_found' }), {}],
    [
      'an empty sprint',
      toSprintView(
        board({ sprint: { ...board().sprint, counts: { total: 0, byStatus: {} } }, columns: [] }),
        {
          asOf: AS_OF,
        },
      ),
      {},
    ],
    ['loading', null, {}],
    ['an error', null, { error: 'The board data was missing.' }],
  ];

  it.each(cases)('%s has no violations', async (_name, view, props) => {
    const { container } = show(view, { headingLevel: 1, ...props });
    await expectNoAxeViolations(container);
  });
});

describe('SPRINT_BOARD_CSS', () => {
  it('is plain CSS with tokens, a narrow layout, dark colours and a focus style', () => {
    expect(SPRINT_BOARD_CSS).toContain('--usb-bg:');
    expect(SPRINT_BOARD_CSS).toContain('var(--color-background-primary');
    expect(SPRINT_BOARD_CSS).toMatch(/@container[^{]*max-width/);
    expect(SPRINT_BOARD_CSS).toContain('.usb[data-theme=dark]');
    expect(SPRINT_BOARD_CSS).toContain('prefers-color-scheme:dark');
    expect(SPRINT_BOARD_CSS).toContain(':focus-visible');
  });

  it('loads nothing: no url(), @import or @font-face', () => {
    expect(SPRINT_BOARD_CSS).not.toMatch(/url\(|@import|@font-face/i);
  });
});
