// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import {
  SPRINT_VIEW_PRIORITIES,
  SPRINT_VIEW_STATUS_LABELS,
  SPRINT_VIEW_STATUSES,
} from '../src/index.js';
import {
  Badge,
  Card,
  EmptyState,
  ErrorState,
  LoadingState,
  PriorityLabel,
  Progress,
  StatusBadge,
  Table,
  WebViewHost,
  type TableProps,
} from '../src/react.js';
import { expectNoAxeViolations } from './axe.js';

afterEach(cleanup);

interface Row {
  id: string;
  name: string;
  tasks: number;
}
const TABLE: TableProps<Row> = {
  caption: 'Sprints',
  columns: [
    { key: 'name', header: 'Name', cell: (row) => row.name, rowHeader: true },
    { key: 'tasks', header: 'Tasks', cell: (row) => row.tasks, align: 'end' },
  ],
  rows: [
    { id: 'a', name: 'Sprint 1', tasks: 4 },
    { id: 'b', name: 'Sprint 2', tasks: 12 },
  ],
  rowKey: (row) => row.id,
};

describe('Badge, StatusBadge and PriorityLabel', () => {
  it('shows a tone and a prefix for screen readers', () => {
    const { container } = render(
      <Badge tone="success" prefix="Result">
        Passed
      </Badge>,
    );
    expect(container.textContent).toBe('Result: Passed');
    expect(container.querySelector('.usb-badge')?.getAttribute('data-tone')).toBe('success');
    expect(container.querySelector('.usb-vh')?.textContent).toBe('Result: ');
  });

  it.each(SPRINT_VIEW_STATUSES)('names the status %s in text, not by colour alone', (status) => {
    const { container } = render(<StatusBadge status={status} />);
    expect(container.textContent).toBe(`Status: ${SPRINT_VIEW_STATUS_LABELS[status]}`);
    expect(container.querySelector(`[data-status="${status}"]`)).toBeTruthy();
  });

  it.each(SPRINT_VIEW_PRIORITIES)('names the priority %s in text', (priority) => {
    const { container } = render(<PriorityLabel priority={priority} />);
    expect(container.textContent?.toLowerCase()).toBe(`priority: ${priority}`);
  });

  it('shows a status a project defines, coloured by category and tone', () => {
    const { container } = render(
      <StatusBadge status="booked" label="Booked" category="done" tone="success" />,
    );
    expect(container.textContent).toBe('Status: Booked');
    const badge = container.querySelector('.usb-status');
    expect(badge?.getAttribute('data-category')).toBe('done');
    expect(badge?.getAttribute('data-dot')).toBe('success');
    cleanup();
    expect(render(<StatusBadge status="constructor" />).container.textContent).toBe(
      'Status: constructor',
    );
  });

  it('takes another label and no prefix', () => {
    const { container } = render(<StatusBadge status="done" label="Shipped" prefix="" />);
    expect(container.textContent).toBe('Shipped');
  });
});

describe('Card', () => {
  it('shows a reference, a label, a title, named details and more', () => {
    render(
      <Card
        title="Write the docs"
        reference="DEV-1"
        label={<PriorityLabel priority="high" />}
        details={[{ label: 'Assignee', value: 'Sam' }]}
      >
        <p>More</p>
      </Card>,
    );
    for (const text of ['Write the docs', 'DEV-1', 'High', 'Sam', 'More']) {
      expect(screen.getByText(text)).toBeTruthy();
    }
    expect(screen.getByRole('term').textContent).toBe('Assignee');
  });

  it('leaves out the parts it is not given', () => {
    const { container } = render(<Card title="Only a title" as="article" />);
    expect(screen.getByRole('article').textContent).toBe('Only a title');
    expect(container.querySelector('dl, .usb-card-top')).toBeNull();
  });
});

describe('Table', () => {
  it('has a caption, column headers, row headers and cells', () => {
    render(<Table {...TABLE} />);
    const table = screen.getByRole('table', { name: 'Sprints' });
    const headers = within(table).getAllByRole('columnheader');
    expect(headers.map((header) => header.textContent)).toEqual(['Name', 'Tasks']);
    const row = within(table).getByRole('row', { name: 'Sprint 2 12' });
    expect(within(row).getByRole('rowheader').textContent).toBe('Sprint 2');
    expect(within(row).getByRole('cell').getAttribute('data-align')).toBe('end');
  });

  it('can be scrolled by keyboard', () => {
    render(<Table {...TABLE} />);
    expect(screen.getByRole('group', { name: 'Sprints' }).getAttribute('tabindex')).toBe('0');
  });

  it('says so when it has no rows, and can hide its caption', () => {
    render(<Table {...TABLE} rows={[]} empty="No sprints yet" captionHidden />);
    expect(screen.getByRole('cell', { name: 'No sprints yet' }).getAttribute('colspan')).toBe('2');
    expect(screen.getByRole('table', { name: 'Sprints' })).toBeTruthy();
    expect(screen.getByText('Sprints').className).toBe('usb-vh');
  });
});

describe('Progress', () => {
  const fill = (container: HTMLElement) =>
    container.querySelector<HTMLElement>('.usb-progress-fill')?.style.width;

  it('shows a bar and the counts', () => {
    const { container } = render(<Progress label="Tasks done" value={3} max={8} />);
    const bar = screen.getByRole('progressbar', { name: 'Tasks done' });
    expect(bar.getAttribute('aria-valuenow')).toBe('38');
    expect(bar.getAttribute('aria-valuetext')).toBe('3 of 8');
    expect(fill(container)).toBe('37.5%');
    expect(screen.getByText('3 of 8')).toBeTruthy();
  });

  it('shows the counts alone, in the locale', () => {
    const { container } = render(
      <Progress label="Tasks done" value={1200} max={4000} variant="counts" locale="en-GB" />,
    );
    expect(container.textContent).toBe('Tasks done 1,200 of 4,000');
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it.each([
    ['nothing to do', 0, 0, '0%', '0 of 0'],
    ['more than the most', 9, 8, '100%', '8 of 8'],
    ['less than none', -1, 8, '0%', '0 of 8'],
    ['not a number', Number.NaN, 8, '0%', '0 of 8'],
  ])('stays in range with %s', (_name, value, max, width, text) => {
    const { container } = render(<Progress label="Done" value={value} max={max} />);
    expect(fill(container)).toBe(width);
    expect(screen.getByRole('progressbar').getAttribute('aria-valuetext')).toBe(text);
  });
});

describe('states', () => {
  it('an empty state is not announced', () => {
    const { container } = render(<EmptyState title="No sprints">Start one.</EmptyState>);
    expect(container.textContent).toBe('No sprintsStart one.');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(container.querySelector('[data-kind="empty"]')).toBeTruthy();
  });

  it('an error state is an alert and can offer an action', () => {
    render(
      <ErrorState title="Could not load" action={<button type="button">Try again</button>}>
        The server did not answer.
      </ErrorState>,
    );
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('The server did not answer.');
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('a loading state is a status', () => {
    render(<LoadingState title="Loading…" />);
    expect(screen.getByRole('status').textContent).toBe('Loading…');
  });
});

describe('primitives accessibility (axe)', () => {
  const cases: Array<[string, ReactElement]> = [
    ['Badge', <Badge tone="info">New</Badge>],
    ['StatusBadge', <StatusBadge status="in_progress" />],
    ['PriorityLabel', <PriorityLabel priority="urgent" />],
    ['Card', <Card title="Title" reference="DEV-1" details={[{ label: 'Area', value: 'Docs' }]} />],
    [
      'Card in a list',
      <ul>
        <Card as="li" title="Title" />
      </ul>,
    ],
    ['Table', <Table {...TABLE} />],
    ['Table with no rows', <Table {...TABLE} rows={[]} captionHidden />],
    ['Progress bar', <Progress label="Done" value={1} max={2} />],
    ['Progress counts', <Progress label="Done" value={1} max={2} variant="counts" />],
    ['EmptyState', <EmptyState title="Nothing here">Add something.</EmptyState>],
    ['ErrorState', <ErrorState title="It failed">Try later.</ErrorState>],
    ['LoadingState', <LoadingState title="Loading…" />],
  ];

  it.each(cases)('%s has no violations', async (_name, element) => {
    const { container } = render(
      <main>
        <h1>Page</h1>
        <WebViewHost>{element}</WebViewHost>
      </main>,
    );
    await expectNoAxeViolations(container);
  });
});
