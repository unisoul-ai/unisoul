/** The memory tools for the PM parity changes, against both local stores. */
import { describe, expect, it } from 'vitest';
import {
  InMemoryMemoryStore,
  MEMORY_REASON_REQUIRED_ACTIONS,
  MEMORY_WRITE_ACTION_ARGS,
  MEMORY_WRITE_REQUIRED_ARGS,
  SqliteMemoryStore,
  callMemoryTool,
  memoryToolDefinitions,
  type MemoryStore,
} from '../src/index.js';

const ACTOR = {
  agentConnectionId: '22222222-2222-4222-8222-222222222222',
  name: 'Claude laptop',
  client: 'Claude Code',
};

const STORES: Array<{ name: string; make: () => MemoryStore }> = [
  {
    name: 'in-memory',
    make: () => new InMemoryMemoryStore({ webBaseUrl: 'https://unisoul.example' }),
  },
  {
    name: 'sqlite',
    make: () => new SqliteMemoryStore({ path: ':memory:', webBaseUrl: 'https://unisoul.example' }),
  },
];

describe('memory_write description and required arguments (G5)', () => {
  const [read, write] = memoryToolDefinitions();

  it('mentions every required argument of every action', () => {
    for (const [action, args] of Object.entries(MEMORY_WRITE_REQUIRED_ARGS)) {
      expect(write!.description).toContain(`${action}: ${args.join(', ')}`);
      for (const arg of args) {
        expect(MEMORY_WRITE_ACTION_ARGS[action]).toContain(arg);
      }
    }
    // Every write action has a required-args entry.
    expect(Object.keys(MEMORY_WRITE_REQUIRED_ARGS).sort()).toEqual(
      Object.keys(MEMORY_WRITE_ACTION_ARGS).sort(),
    );
  });

  it('documents where reason is required on the reason schema', () => {
    const reason = (write!.inputSchema.properties as Record<string, { description: string }>)
      .reason!;
    for (const action of MEMORY_REASON_REQUIRED_ACTIONS) {
      expect(reason.description).toContain(action);
    }
    expect(MEMORY_REASON_REQUIRED_ACTIONS).toEqual([
      'update',
      'archive',
      'unarchive',
      'unlink',
      'sprint_update',
      'sprint_complete',
      'sprint_archive',
    ]);
    for (const optional of [
      'link',
      'sprint_create',
      'sprint_start',
      'sprint_assign',
      'sprint_merge',
    ]) {
      expect(reason.description).toContain(optional);
    }
  });

  it('documents the new actions and never says AI', () => {
    expect(read!.description).toContain('action=board');
    expect(read!.description).toContain('action=assignees');
    expect(read!.description).toContain('Current');
    expect(write!.description).toContain('sprint_merge');
    expect(write!.description).toContain('batch');
    expect(write!.description).toContain('body_format=notion');
    for (const definition of [read!, write!]) {
      expect(definition.description).not.toMatch(/\bAI\b/);
    }
  });
});

describe.each(STORES)('memory tools PM parity ($name)', ({ make }) => {
  async function run(store: MemoryStore, kind: 'read' | 'write', args: Record<string, unknown>) {
    const result = await callMemoryTool(store, kind, args, { actor: ACTOR });
    if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
    // Tool payloads are plain JSON; the tests read them loosely.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return result.payload as Record<string, any>;
  }
  async function fail(store: MemoryStore, kind: 'read' | 'write', args: Record<string, unknown>) {
    const result = await callMemoryTool(store, kind, args, { actor: ACTOR });
    if (result.ok) throw new Error('expected a failure');
    return result.error;
  }

  it('names every missing argument at once, and sprint_assign needs no reason', async () => {
    const store = make();
    const error = await fail(store, 'write', { action: 'update' });
    expect(error.code).toBe('validation_failed');
    expect(error.message).toContain('missing id, expected_revision, reason');
    expect(error.details).toMatchObject({ missing: ['id', 'expected_revision', 'reason'] });
    const unlink = await fail(store, 'write', { action: 'unlink', from_id: '#1' });
    expect(unlink.details.missing).toEqual(['to_id', 'link_type', 'reason']);

    const project = await run(store, 'write', { action: 'create', type: 'project', title: 'Web' });
    const task = await run(store, 'write', {
      action: 'create',
      type: 'task',
      title: 'Hero',
      parent_project_id: project.record.ref,
    });
    const sprint = await run(store, 'write', {
      action: 'sprint_create',
      project_id: project.record.id,
      name: 'Week 1',
    });
    const assigned = await run(store, 'write', {
      action: 'sprint_assign',
      task_ids: [task.record.ref],
      sprint_id: sprint.sprint.id,
    });
    expect(assigned.moved[0]).toMatchObject({ ref: 'WEB-2', sprint_id: sprint.sprint.id });
    // sprint_start and link need no reason either.
    await run(store, 'write', { action: 'sprint_start', sprint_id: sprint.sprint.id });
    const note = await run(store, 'write', { action: 'create', type: 'note', title: 'N' });
    const link = await run(store, 'write', {
      action: 'link',
      from_id: note.record.ref,
      to_id: 2,
      link_type: 'related_to',
    });
    expect(link.link.reason).toBe('link');
    // sprint_complete needs a reason, except as a dry run.
    expect(
      (await fail(store, 'write', { action: 'sprint_complete', sprint_id: sprint.sprint.id }))
        .details.missing,
    ).toEqual(['reason']);
    expect(
      await run(store, 'write', {
        action: 'sprint_complete',
        sprint_id: sprint.sprint.id,
        dry_run: true,
      }),
    ).toMatchObject({ completed: false });
  });

  it('returns number, ref, key, url, label, priority and assignee (G1, G2, G6, G7, G8)', async () => {
    const store = make();
    const project = await run(store, 'write', {
      action: 'create',
      type: 'project',
      title: 'Development',
    });
    expect(project.record).toMatchObject({
      number: 1,
      ref: '#1',
      key: 'DEV',
      url: `https://unisoul.example/my-anything/memory/${project.record.id}`,
    });
    const task = await run(store, 'write', {
      action: 'create',
      type: 'task',
      title: 'Write the post',
      parent_project_id: 'DEV-1',
      assignee: { agent_connection_id: ACTOR.agentConnectionId, name: 'Claude laptop' },
    });
    expect(task.record).toMatchObject({
      ref: 'DEV-2',
      priority: null,
      assignee: { kind: 'agent', id: ACTOR.agentConnectionId, name: 'Claude laptop' },
      fields: { assignee: 'Claude laptop' },
    });
    const got = await run(store, 'read', { action: 'get', id: 'DEV-2' });
    expect(got.record.id).toBe(task.record.id);
    expect(got.links_in[0].other).toMatchObject({ ref: '#1', number: 1 });
    const search = await run(store, 'read', { action: 'search', query: 'DEV-2' });
    expect(search.items[0]).toMatchObject({
      id: task.record.id,
      ref: 'DEV-2',
      url: task.record.url,
    });
    const mine = await run(store, 'read', { action: 'search', assigned_to_me: true });
    expect(mine.items.map((item: { id: string }) => item.id)).toEqual([task.record.id]);
    const none = await run(store, 'read', { action: 'search', priority: 'none' });
    expect(none.items).toHaveLength(1);

    const updated = await run(store, 'write', {
      action: 'update',
      id: 'DEV-2',
      expected_revision: 1,
      reason: 'Hand over',
      assignee: 'Riley',
      patch: { fields: { priority: 'high' } },
    });
    expect(updated.record).toMatchObject({
      priority: 'high',
      assignee: { kind: 'text', name: 'Riley' },
    });
    const assignees = await run(store, 'read', { action: 'assignees' });
    expect(assignees.assignees).toEqual(
      expect.arrayContaining([
        { kind: 'agent', id: ACTOR.agentConnectionId, name: 'Claude laptop', open_task_count: 0 },
        { kind: 'text', name: 'Riley', open_task_count: 1 },
      ]),
    );

    // Workspace sprints, labels and the board.
    const ws = await run(store, 'write', { action: 'sprint_create', name: 'MVP' });
    expect(ws.sprint).toMatchObject({
      project_id: null,
      scope: 'workspace',
      label: 'Next',
      url: `https://unisoul.example/my-anything/memory/sprints/${ws.sprint.id}`,
    });
    await run(store, 'write', {
      action: 'sprint_assign',
      task_ids: ['DEV-2'],
      sprint_id: ws.sprint.id,
    });
    await run(store, 'write', { action: 'sprint_start', sprint_id: ws.sprint.id });
    const sprints = await run(store, 'read', { action: 'sprints' });
    expect(sprints).toMatchObject({ scope: 'workspace', active_sprint_id: ws.sprint.id });
    expect(sprints.sprints[0]).toMatchObject({ label: 'Current' });
    const board = await run(store, 'read', { action: 'board', sprint: 'current' });
    const column = board.columns.find((c: { status: string }) => c.status === 'not_started');
    expect(column.tasks[0]).toMatchObject({
      ref: 'DEV-2',
      project: { id: project.record.id, key: 'DEV', ref: '#1', title: 'Development' },
    });
  });

  it('batch: @client_ref, per-operation results, atomic errors name the index (G4)', async () => {
    const store = make();
    const result = await run(store, 'write', {
      action: 'batch',
      operations: [
        { action: 'create', client_ref: 'web', type: 'project', title: 'Website', key: 'WEB' },
        {
          action: 'create',
          client_ref: 'hero',
          type: 'task',
          title: 'Hero',
          parent_project_id: '@web',
        },
        {
          action: 'create',
          client_ref: 'copy',
          type: 'task',
          title: 'Copy',
          parent_project_id: '@web',
          body: '<b>Bold</b> plan',
          body_format: 'notion',
        },
        { action: 'link', from_id: '@copy', to_id: '@hero', link_type: 'depends_on' },
        { action: 'sprint_create', client_ref: 'mvp', name: 'MVP' },
        { action: 'sprint_assign', task_ids: ['@hero', '@copy'], sprint_id: '@mvp' },
      ],
    });
    expect(result).toMatchObject({ action: 'batch', atomic: true, ok: true });
    expect(result.results).toHaveLength(6);
    expect(result.client_refs.hero).toMatchObject({ ref: 'WEB-2' });
    expect(result.results[2].result.record.body).toBe('**Bold** plan');
    expect(result.results[5].result.moved).toHaveLength(2);

    const error = await fail(store, 'write', {
      action: 'batch',
      operations: [
        { action: 'create', type: 'note', title: 'Kept?' },
        { action: 'update', id: 'WEB-2' },
      ],
    });
    expect(error.code).toBe('validation_failed');
    expect(error.details).toMatchObject({ index: 1, missing: ['expected_revision', 'reason'] });
    const stillThere = await run(store, 'read', { action: 'search', query: 'Kept' });
    expect(stillThere.items).toHaveLength(0);

    const failedMiddle = await fail(store, 'write', {
      action: 'batch',
      operations: [
        { action: 'create', type: 'note', title: 'Kept?' },
        { action: 'archive', id: '#999', reason: 'Gone' },
        { action: 'create', type: 'note', title: 'After' },
      ],
    });
    expect(failedMiddle).toMatchObject({ code: 'not_found', details: { index: 1 } });
    expect((await run(store, 'read', { action: 'search', query: 'Kept' })).items).toHaveLength(0);

    const partial = await run(store, 'write', {
      action: 'batch',
      atomic: false,
      operations: [
        { action: 'create', type: 'note', title: 'Kept' },
        { action: 'archive', id: '#999', reason: 'Gone' },
      ],
    });
    expect(partial.ok).toBe(false);
    expect(partial.results[1]).toMatchObject({ index: 1, ok: false, error: { code: 'not_found' } });
    expect((await run(store, 'read', { action: 'search', query: 'Kept' })).items).toHaveLength(1);

    const tooMany = await fail(store, 'write', {
      action: 'batch',
      operations: Array.from({ length: 101 }, () => ({
        action: 'create',
        type: 'note',
        title: 'x',
      })),
    });
    expect(tooMany.message).toContain('at most 100');
    const unknownArg = await fail(store, 'write', {
      action: 'batch',
      operations: [{ action: 'create', type: 'note', title: 'x', expected_revision: 1 }],
    });
    expect(unknownArg.details).toMatchObject({ index: 0 });
  });

  it('sprint_merge folds duplicate sprints into one workspace sprint (G3)', async () => {
    const store = make();
    const ids: string[] = [];
    for (const title of ['Alpha', 'Beta']) {
      const project = await run(store, 'write', { action: 'create', type: 'project', title });
      const task = await run(store, 'write', {
        action: 'create',
        type: 'task',
        title: `${title} task`,
        parent_project_id: project.record.id,
      });
      const sprint = await run(store, 'write', {
        action: 'sprint_create',
        project_id: project.record.id,
        name: 'MVP',
      });
      await run(store, 'write', {
        action: 'sprint_assign',
        task_ids: [task.record.id],
        sprint_id: sprint.sprint.id,
      });
      ids.push(sprint.sprint.id);
    }
    const target = await run(store, 'write', { action: 'sprint_create', name: 'MVP' });
    const merged = await run(store, 'write', {
      action: 'sprint_merge',
      source_sprint_ids: ids,
      target_sprint_id: target.sprint.id,
    });
    expect(merged.moved_task_ids).toHaveLength(2);
    expect(merged.sources.every((s: { archived: boolean }) => s.archived)).toBe(true);
    expect(merged.sources[0].merged_into_sprint_id).toBe(target.sprint.id);
    const all = await run(store, 'read', {
      action: 'sprints',
      scope: 'all',
      include_archived: true,
    });
    expect(all.sprints).toHaveLength(3);
  });
});
