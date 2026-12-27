import { describe, expect, it, vi } from 'vitest';
import {
  InMemoryMemoryStore,
  MEMORY_ALL_STATUSES,
  MEMORY_ERROR_CODES,
  MemoryError,
  callMemoryTool,
  memoryToolDefinitions,
  memoryToolNames,
  type CommitChangeInput,
  type MemoryRecord,
  type MemoryStore,
  type MemoryToolContext,
  type MemoryToolKind,
} from '../src/index.js';

const WS = '11111111-1111-4111-8111-111111111111';
const AGENT = '22222222-2222-4222-8222-222222222222';
const RECORD_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_ID = '44444444-4444-4444-8444-444444444444';
const ACTOR = { agentConnectionId: AGENT, name: 'Claude laptop', client: 'Claude Code' };

function record(partial: Partial<MemoryRecord> = {}): MemoryRecord {
  const at = new Date('2026-12-10T01:00:00.000Z');
  return {
    id: RECORD_ID,
    workspaceId: WS,
    type: 'task',
    title: 'Ship slice 2',
    body: 'Body text',
    tags: ['memory'],
    status: 'not_started',
    fields: { priority: 'medium' },
    revision: 3,
    createdAt: at,
    createdByAgentConnectionId: AGENT,
    createdByName: ACTOR.name,
    updatedAt: at,
    updatedByAgentConnectionId: AGENT,
    updatedByName: ACTOR.name,
    archivedAt: null,
    ...partial,
  };
}

function mockStore(overrides: Partial<MemoryStore> = {}) {
  const store = {
    commitChange: vi.fn<MemoryStore['commitChange']>(async () => ({
      record: record(),
      revision: 3,
    })),
    getRecord: vi.fn<MemoryStore['getRecord']>(async () => ({
      record: record(),
      linksOut: [],
      linksIn: [],
    })),
    search: vi.fn<MemoryStore['search']>(async () => ({
      items: [{ record: record(), rank: null }],
      nextCursor: null,
    })),
    getHistory: vi.fn<MemoryStore['getHistory']>(async () => []),
    getParentProjects: vi.fn<MemoryStore['getParentProjects']>(async () => new Map()),
    getSummary: vi.fn<MemoryStore['getSummary']>(),
    listSprints: vi.fn<MemoryStore['listSprints']>(async () => []),
    getSprint: vi.fn<MemoryStore['getSprint']>(),
    previewSprintCompletion: vi.fn<MemoryStore['previewSprintCompletion']>(),
    createSprint: vi.fn<MemoryStore['createSprint']>(),
    updateSprint: vi.fn<MemoryStore['updateSprint']>(),
    startSprint: vi.fn<MemoryStore['startSprint']>(),
    assignSprint: vi.fn<MemoryStore['assignSprint']>(),
    completeSprint: vi.fn<MemoryStore['completeSprint']>(),
    archiveSprint: vi.fn<MemoryStore['archiveSprint']>(),
    getBoard: vi.fn<MemoryStore['getBoard']>(),
    listAssignees: vi.fn<MemoryStore['listAssignees']>(async () => []),
    mergeSprints: vi.fn<MemoryStore['mergeSprints']>(),
    commitBatch: vi.fn<MemoryStore['commitBatch']>(),
    listHubs: vi.fn<MemoryStore['listHubs']>(async () => []),
    getHubIndex: vi.fn<MemoryStore['getHubIndex']>(),
    getBacklinks: vi.fn<MemoryStore['getBacklinks']>(),
    getGraph: vi.fn<MemoryStore['getGraph']>(),
    getPath: vi.fn<MemoryStore['getPath']>(),
    lint: vi.fn<MemoryStore['lint']>(),
    addHub: vi.fn<MemoryStore['addHub']>(),
    removeHub: vi.fn<MemoryStore['removeHub']>(),
    addFile: vi.fn<MemoryStore['addFile']>(),
    linkFile: vi.fn<MemoryStore['linkFile']>(),
    getFile: vi.fn<MemoryStore['getFile']>(),
    getFileContent: vi.fn<MemoryStore['getFileContent']>(),
    getFileText: vi.fn<MemoryStore['getFileText']>(),
    listFiles: vi.fn<MemoryStore['listFiles']>(),
    archiveFile: vi.fn<MemoryStore['archiveFile']>(),
    unarchiveFile: vi.fn<MemoryStore['unarchiveFile']>(),
    citeFile: vi.fn<MemoryStore['citeFile']>(),
    unciteFile: vi.fn<MemoryStore['unciteFile']>(),
    listFileCitations: vi.fn<MemoryStore['listFileCitations']>(),
    listRecordFiles: vi.fn<MemoryStore['listRecordFiles']>(),
    close: vi.fn<MemoryStore['close']>(async () => undefined),
  };
  if (overrides.commitChange) store.commitChange.mockImplementation(overrides.commitChange);
  if (overrides.getRecord) store.getRecord.mockImplementation(overrides.getRecord);
  if (overrides.search) store.search.mockImplementation(overrides.search);
  return store;
}

const CONTEXT: MemoryToolContext = { workspaceId: WS, actor: ACTOR };

async function call(
  kind: MemoryToolKind,
  args: unknown,
  store: MemoryStore,
  context: MemoryToolContext = CONTEXT,
) {
  return callMemoryTool(store, kind, args, context);
}

function payload(result: Awaited<ReturnType<typeof call>>): Record<string, unknown> {
  if (!result.ok) throw new Error(`expected success, got ${result.error.code}`);
  return result.payload;
}

function failure(result: Awaited<ReturnType<typeof call>>) {
  if (result.ok) throw new Error('expected failure');
  return result.error;
}

describe('memory tools: definitions', () => {
  it('defines a read tool and a write tool with annotations and Agent-facing copy', () => {
    const [read, write] = memoryToolDefinitions();
    expect(read).toMatchObject({
      name: 'memory',
      kind: 'read',
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    });
    expect(write).toMatchObject({
      name: 'memory_write',
      kind: 'write',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    });
    expect(read!.description).toContain('Start a session with action=hubs');
    expect(write!.description).toContain('expected_revision');
    expect(write!.description).toContain('memory get');
    expect(write!.description).toContain('rewrite the body');
    for (const definition of [read!, write!]) {
      expect(definition.description).not.toMatch(/\bAI\b/);
      expect(definition.inputSchema).toMatchObject({ required: ['action'] });
    }
  });

  it('prefixes names for servers that namespace their tools', () => {
    const names = memoryToolNames('acme__');
    expect(names).toEqual({ read: 'acme__memory', write: 'acme__memory_write' });
    const [read, write] = memoryToolDefinitions({ prefix: 'acme__' });
    expect(read!.name).toBe('acme__memory');
    expect(write!.description).toContain('acme__memory get');
  });
});

describe('memory tools: argument mapping', () => {
  it('maps search, get and history to the store with the scope', async () => {
    const store = mockStore();
    const search = await call(
      'read',
      { action: 'search', query: 'slice', type: 'task', tag: 'memory', limit: 5, cursor: 'abc' },
      store,
    );
    expect(store.search).toHaveBeenCalledWith(
      {
        query: 'slice',
        type: 'task',
        status: undefined,
        priority: undefined,
        tag: 'memory',
        projectId: undefined,
        assignee: undefined,
        area: undefined,
        updatedSince: undefined,
        sprintId: undefined,
        sprint: undefined,
        assigneeId: undefined,
        assignedToMe: undefined,
        sort: undefined,
        includeArchived: false,
        limit: 5,
        cursor: 'abc',
      },
      { workspaceId: WS, actor: ACTOR },
    );
    const items = payload(search).items as Array<Record<string, unknown>>;
    expect(items[0]).toMatchObject({
      id: RECORD_ID,
      excerpt: 'Body text',
      archived: false,
      sprint: null,
    });

    await call('read', { action: 'get', id: RECORD_ID }, store);
    expect(store.getRecord).toHaveBeenCalledWith(RECORD_ID, { workspaceId: WS });

    await call('read', { action: 'history', id: RECORD_ID, limit: 2, before_revision: 3 }, store);
    expect(store.getHistory).toHaveBeenCalledWith(
      RECORD_ID,
      { limit: 2, beforeRevision: 3 },
      { workspaceId: WS },
    );
  });

  it('leaves the scope out for a local call with no workspace', async () => {
    const store = mockStore();
    await call('read', { action: 'get', id: RECORD_ID }, store, {});
    expect(store.getRecord).toHaveBeenCalledWith(RECORD_ID, undefined);
  });

  it('returns get with ISO dates and labelled links', async () => {
    const store = mockStore({
      getRecord: vi.fn(async () => ({
        record: record(),
        linksOut: [],
        linksIn: [
          {
            linkId: OTHER_ID,
            linkType: 'contains' as const,
            label: 'part of' as const,
            reason: null,
            createdAt: new Date('2026-12-10T00:00:00.000Z'),
            createdByName: 'Cursor',
            other: {
              id: OTHER_ID,
              type: 'project' as const,
              title: 'P',
              status: 'active',
              archived: false,
            },
          },
        ],
      })),
    });
    const result = payload(await call('read', { action: 'get', id: RECORD_ID }, store));
    expect((result.record as Record<string, unknown>).updated_at).toBe('2026-12-10T01:00:00.000Z');
    expect(result.links_in).toEqual([
      expect.objectContaining({
        label: 'part of',
        created_at: '2026-12-10T00:00:00.000Z',
        other: expect.objectContaining({ id: OTHER_ID, type: 'project', archived: false }),
      }),
    ]);
  });

  it.each([
    [
      {
        action: 'create',
        type: 'task',
        title: 'T',
        body: 'B',
        tags: ['x'],
        status: 'waiting',
        fields: { priority: 'high' },
      },
      {
        kind: 'create',
        type: 'task',
        title: 'T',
        body: 'B',
        tags: ['x'],
        status: 'waiting',
        fields: { priority: 'high' },
      },
    ],
    [
      { action: 'create', type: 'note', title: 'T', parent_project_id: OTHER_ID },
      { kind: 'create', type: 'note', title: 'T', parentProjectId: OTHER_ID },
    ],
    [
      { action: 'update', id: RECORD_ID, expected_revision: 3, reason: 'r', patch: { title: 'N' } },
      { kind: 'update', id: RECORD_ID, expectedRevision: 3, reason: 'r', patch: { title: 'N' } },
    ],
    [
      { action: 'update', id: RECORD_ID, expected_revision: 3, reason: 'r', backlog: true },
      { kind: 'update', id: RECORD_ID, expectedRevision: 3, reason: 'r', sprintId: null },
    ],
    [
      { action: 'archive', id: RECORD_ID, reason: 'done' },
      { kind: 'archive', id: RECORD_ID, reason: 'done' },
    ],
    [
      { action: 'unarchive', id: RECORD_ID, reason: 'back', expected_revision: 4 },
      { kind: 'unarchive', id: RECORD_ID, reason: 'back', expectedRevision: 4 },
    ],
    [
      {
        action: 'link',
        from_id: OTHER_ID,
        to_id: RECORD_ID,
        link_type: 'contains',
        replace_parent: true,
      },
      {
        kind: 'link',
        fromId: OTHER_ID,
        toId: RECORD_ID,
        linkType: 'contains',
        replaceParent: true,
      },
    ],
    [
      {
        action: 'unlink',
        from_id: OTHER_ID,
        to_id: RECORD_ID,
        link_type: 'related_to',
        reason: 'r',
      },
      { kind: 'unlink', fromId: OTHER_ID, toId: RECORD_ID, linkType: 'related_to', reason: 'r' },
    ],
  ])('maps write %o to a MemoryChange', async (args, change) => {
    const store = mockStore();
    const result = payload(await call('write', args, store));
    expect(result).toMatchObject({ action: args.action, revision: 3 });
    expect(store.commitChange).toHaveBeenCalledWith({ workspaceId: WS, actor: ACTOR, change });
  });

  it('passes no actor or workspace when the context has none', async () => {
    const store = mockStore();
    await call('write', { action: 'create', type: 'note', title: 'T' }, store, {});
    const input = store.commitChange.mock.calls[0]![0] as CommitChangeInput;
    expect(input).toEqual({ change: { kind: 'create', type: 'note', title: 'T' } });
  });
});

describe('memory tools: rejected input', () => {
  it.each([
    ['read', { action: 'create' }, 'invalid_params', 'search, get, history'],
    ['write', {}, 'invalid_params', 'create, update'],
    ['read', { action: 'get', id: RECORD_ID, surprise: 1 }, 'unknown_field', 'surprise'],
    [
      'read',
      { action: 'get', id: RECORD_ID, query: 'x' },
      'unknown_field',
      'query belongs to action=search',
    ],
    [
      'write',
      { action: 'create', type: 'note', title: 'T', reason: 'x' },
      'unknown_field',
      'reason belongs to action=update',
    ],
    ['read', { action: 'search', workspace_id: WS }, 'unknown_field', 'workspace_id'],
    [
      'write',
      { action: 'create', type: 'note', title: 'T', workspace_id: WS },
      'unknown_field',
      'Valid arguments: action, type, title',
    ],
    [
      'write',
      { action: 'create', type: 'note', title: 'T', actor: { name: 'x' } },
      'unknown_field',
      'actor',
    ],
    [
      'write',
      {
        action: 'update',
        id: RECORD_ID,
        expected_revision: 1,
        reason: 'r',
        patch: {},
        parent_project_id: OTHER_ID,
      },
      'unknown_field',
      'parent_project_id belongs to action=create',
    ],
    [
      'read',
      { action: 'get', id: RECORD_ID, updated_since: '2026-12-01' },
      'unknown_field',
      'updated_since belongs to action=search',
    ],
    [
      'read',
      { action: 'search', parent_project_id: OTHER_ID },
      'unknown_field',
      'parent_project_id',
    ],
    ['read', 'not an object', 'invalid_params', 'arguments must be an object'],
  ] as const)('%s %o is rejected', async (kind, args, code, text) => {
    const store = mockStore();
    const error = failure(await call(kind, args, store));
    expect(error.code).toBe(code);
    expect(error.message).toContain(text);
    expect(store.commitChange).not.toHaveBeenCalled();
    expect(store.search).not.toHaveBeenCalled();
  });

  it.each([
    [
      { action: 'update', id: RECORD_ID, expected_revision: 1, reason: 'r', backlog: false },
      'backlog',
    ],
    [
      {
        action: 'update',
        id: RECORD_ID,
        expected_revision: 1,
        reason: 'r',
        backlog: true,
        sprint_id: OTHER_ID,
      },
      'sprint_id',
    ],
  ])('rejects a contradictory sprint move %o', async (args, field) => {
    const store = mockStore();
    const error = failure(await call('write', args, store));
    expect(error).toMatchObject({ code: 'validation_failed', details: { field } });
    expect(store.commitChange).not.toHaveBeenCalled();
  });

  it('rethrows unexpected errors for the server to log', async () => {
    const store = mockStore({
      search: vi.fn(async () => {
        throw new Error('disk I/O error');
      }),
    });
    await expect(call('read', { action: 'search' }, store)).rejects.toThrow('disk I/O');
  });
});

describe('memory tools: error mapping', () => {
  it.each(MEMORY_ERROR_CODES.map((code) => [code]))('maps %s', async (code) => {
    const store = mockStore({
      commitChange: vi.fn(async () => {
        throw new MemoryError(code, `boom ${code}`, { field: 'title', currentParentId: OTHER_ID });
      }),
    });
    const error = failure(
      await call('write', { action: 'create', type: 'note', title: 'T' }, store),
    );
    expect(error).toMatchObject({
      code,
      details: { field: 'title', currentParentId: OTHER_ID },
    });
  });

  it('returns the current record on revision_conflict and points at the read tool', async () => {
    const store = mockStore({
      commitChange: vi.fn(async () => {
        throw new MemoryError('revision_conflict', 'The record changed since you read it.', {
          currentRevision: 5,
          currentRecord: record({ revision: 5 }),
        });
      }),
    });
    const args = {
      action: 'update',
      id: RECORD_ID,
      expected_revision: 3,
      reason: 'r',
      patch: { title: 'N' },
    };
    const error = failure(await call('write', args, store));
    expect(error.message).toContain('memory get');
    expect(error.details.currentRevision).toBe(5);
    expect(error.details.currentRecord).toMatchObject({
      id: RECORD_ID,
      revision: 5,
      updated_at: '2026-12-10T01:00:00.000Z',
    });
    const prefixed = failure(
      await call('write', args, store, { ...CONTEXT, names: memoryToolNames('acme__') }),
    );
    expect(prefixed.message).toContain('acme__memory get');
  });
});

describe('memory tools: search edge cases', () => {
  it('passes a blank query through as list mode', async () => {
    const store = mockStore();
    await call('read', { action: 'search', query: '   ' }, store);
    expect(store.search.mock.calls[0]![0]).toMatchObject({ query: '   ' });
  });

  it('requires a known status when type is missing', async () => {
    // The store decides: a project can define statuses the tool cannot know.
    const real = new InMemoryMemoryStore();
    const error = failure(await call('read', { action: 'search', status: 'in-progress' }, real));
    expect(error).toMatchObject({ code: 'validation_failed', details: { field: 'status' } });
    expect(error.message).toContain('in_progress');
    expect(MEMORY_ALL_STATUSES).toHaveLength(12);
    const store = mockStore();
    await call('read', { action: 'search', status: 'proposed' }, store);
    expect(store.search.mock.calls[0]![0]).toMatchObject({ status: 'proposed' });
  });

  it('leaves status with type to the store', async () => {
    const store = mockStore();
    await call('read', { action: 'search', type: 'note', status: 'weird' }, store);
    expect(store.search.mock.calls[0]![0]).toMatchObject({ type: 'note', status: 'weird' });
  });

  it('reads status archived as include_archived unless the caller set it', async () => {
    const store = mockStore();
    await call('read', { action: 'search', status: 'archived' }, store);
    expect(store.search.mock.calls[0]![0]).toMatchObject({ includeArchived: true });
    await call('read', { action: 'search', status: 'archived', include_archived: false }, store);
    expect(store.search.mock.calls[1]![0]).toMatchObject({ includeArchived: false });
  });

  it('requires project_id to be a project in this workspace', async () => {
    const note = mockStore({
      getRecord: vi.fn(async () => ({
        record: record({ type: 'note' }),
        linksOut: [],
        linksIn: [],
      })),
    });
    const wrongType = failure(
      await call('read', { action: 'search', project_id: RECORD_ID }, note),
    );
    expect(wrongType).toMatchObject({
      code: 'validation_failed',
      details: { field: 'project_id' },
    });
    expect(note.search).not.toHaveBeenCalled();

    const missing = mockStore({
      getRecord: vi.fn(async () => {
        throw new MemoryError('not_found', 'No memory record with that id in this workspace.', {
          id: RECORD_ID,
        });
      }),
    });
    const gone = failure(await call('read', { action: 'search', project_id: RECORD_ID }, missing));
    expect(gone.code).toBe('not_found');
  });

  it('passes trimmed filters to the store', async () => {
    const store = mockStore();
    payload(
      await call(
        'read',
        {
          action: 'search',
          assignee: '  Cody ',
          area: 'Backend',
          updated_since: '2026-12-01',
          priority: 'high',
        },
        store,
      ),
    );
    expect(store.search.mock.calls[0]![0]).toMatchObject({
      assignee: 'Cody',
      area: 'Backend',
      updatedSince: '2026-12-01T00:00:00Z',
      priority: 'high',
    });
  });

  it.each([
    [{ assignee: '' }, 'assignee'],
    [{ assignee: 'x'.repeat(81) }, 'assignee'],
    [{ assignee: 7 }, 'assignee'],
    [{ area: ' ' }, 'area'],
    [{ updated_since: 'yesterday' }, 'updated_since'],
    [{ updated_since: '2026-02-30' }, 'updated_since'],
    [{ updated_since: '2026-12-01T10:00:00' }, 'updated_since'],
  ])('rejects %o as validation_failed on %s', async (extra, field) => {
    const store = mockStore();
    const error = failure(await call('read', { action: 'search', ...extra }, store));
    expect(error).toMatchObject({ code: 'validation_failed', details: { field } });
    expect(store.search).not.toHaveBeenCalled();
  });
});

describe('memory tools on a real store', () => {
  it('runs a project, task, decision and sprint flow end to end', async () => {
    const store = new InMemoryMemoryStore();
    const context: MemoryToolContext = { actor: { name: 'Claude', client: 'claude-code' } };
    const run = async (kind: MemoryToolKind, args: Record<string, unknown>) =>
      payload(await callMemoryTool(store, kind, args, context));

    const project = (await run('write', { action: 'create', type: 'project', title: 'Launch' }))
      .record as { id: string };
    const task = (
      await run('write', {
        action: 'create',
        type: 'task',
        title: 'Write the press release',
        parent_project_id: project.id,
        fields: { priority: 'high', assignee: 'Claude' },
      })
    ).record as { id: string; revision: number; created_by_name: string };
    expect(task.created_by_name).toBe('Claude');

    const sprint = (
      await run('write', { action: 'sprint_create', project_id: project.id, name: 'Week 1' })
    ).sprint as { id: string; slug: string };
    expect(sprint.slug).toBe('week-1');
    await run('write', { action: 'sprint_start', sprint_id: sprint.id, reason: 'Go' });
    const assigned = await run('write', {
      action: 'sprint_assign',
      task_ids: [task.id],
      sprint_id: sprint.id,
      reason: 'Plan',
    });
    expect(assigned.moved).toEqual([
      expect.objectContaining({ id: task.id, revision: 2, sprint_id: sprint.id }),
    ]);

    const conflict = failure(
      await callMemoryTool(
        store,
        'write',
        {
          action: 'update',
          id: task.id,
          expected_revision: 1,
          reason: 'Stale',
          patch: { status: 'done' },
        },
        context,
      ),
    );
    expect(conflict.code).toBe('revision_conflict');
    expect(conflict.details.currentRecord).toMatchObject({ id: task.id, revision: 2 });

    await run('write', {
      action: 'update',
      id: task.id,
      expected_revision: 2,
      reason: 'Shipped',
      patch: { status: 'done' },
    });
    await run('write', {
      action: 'create',
      type: 'decision',
      title: 'Launch on Tuesday',
      parent_project_id: project.id,
      fields: { decided_on: '2026-12-15' },
    });

    const sprints = await run('read', { action: 'sprints', project_id: project.id });
    expect(sprints.active_sprint_id).toBe(sprint.id);
    const detail = await run('read', { action: 'sprint', project_id: project.id, slug: 'week-1' });
    expect((detail.tasks_by_status as Record<string, unknown[]>).done).toHaveLength(1);
    const bySlugError = failure(
      await callMemoryTool(store, 'read', { action: 'sprint', sprint_id: sprint.id, slug: 'x' }),
    );
    expect(bySlugError.details).toEqual({ field: 'sprint_id' });

    const preview = await run('write', {
      action: 'sprint_complete',
      sprint_id: sprint.id,
      dry_run: true,
    });
    expect(preview).toMatchObject({ completed: false });
    const completed = await run('write', {
      action: 'sprint_complete',
      sprint_id: sprint.id,
      reason: 'Week done',
    });
    expect(completed).toMatchObject({ completed: true, moved_task_ids: [] });

    const found = await run('read', { action: 'search', query: 'press release' });
    expect((found.items as Array<{ id: string; sprint: unknown }>)[0]).toMatchObject({
      id: task.id,
      sprint: { id: sprint.id, name: 'Week 1', status: 'completed', label: 'Done' },
    });
    const children = await run('read', { action: 'search', project_id: project.id });
    expect(children.items as unknown[]).toHaveLength(2);
    const got = await run('read', { action: 'get', id: project.id });
    expect((got.links_out as unknown[]).length).toBe(2);
    const history = await run('read', { action: 'history', id: task.id, limit: 2 });
    expect(history.next_before_revision).toBe(2);
    expect((history.revisions as Array<{ client: string }>)[0]!.client).toBe('claude-code');

    const secret = failure(
      await callMemoryTool(
        store,
        'write',
        { action: 'create', type: 'note', title: 'Keys', body: `ghp_${'F'.repeat(30)}` },
        context,
      ),
    );
    expect(secret.code).toBe('secret_detected');

    const archived = await run('write', {
      action: 'sprint_create',
      project_id: project.id,
      name: 'Later',
    });
    const dropped = await run('write', {
      action: 'sprint_archive',
      sprint_id: (archived.sprint as { id: string }).id,
      reason: 'Not needed',
    });
    expect(dropped.moved_task_ids).toEqual([]);
    const updatedSprint = await run('write', {
      action: 'sprint_create',
      project_id: project.id,
      name: 'Week 2',
    });
    const renamed = await run('write', {
      action: 'sprint_update',
      sprint_id: (updatedSprint.sprint as { id: string }).id,
      expected_revision: 1,
      reason: 'Rename',
      patch: { name: 'Week two', goal: null },
    });
    expect(renamed.sprint).toMatchObject({ name: 'Week two', slug: 'week-2', revision: 2 });
  });
});
