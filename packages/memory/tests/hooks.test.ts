import { describe, expect, it } from 'vitest';
import { InMemoryMemoryStore, MemoryError, type NormalizedActor } from '../src/index.js';
import { AGENT_A, AGENT_B, WS_A, WS_B, expectMemoryError } from './helpers.js';

const USER = '55555555-5555-4555-8555-555555555555';
const actor = { agentConnectionId: AGENT_A, name: 'Claude' };

describe('host hooks', () => {
  it('looks members up per workspace', async () => {
    const asked: string[] = [];
    const store = new InMemoryMemoryStore({
      defaultActor: actor,
      members: async (workspaceId) => {
        asked.push(workspaceId);
        return workspaceId === WS_A ? [{ userId: USER, name: 'Ben' }] : [];
      },
    });
    const task = await store.commitChange({
      workspaceId: WS_A,
      change: { kind: 'create', type: 'task', title: 'Mine', assignee: { userId: USER } },
    });
    expect(task.record.assigneeUserId).toBe(USER);
    expect(task.record.fields.assignee).toBe('Ben');
    await expectMemoryError(
      store.commitChange({
        workspaceId: WS_B,
        change: { kind: 'create', type: 'task', title: 'Theirs', assignee: { userId: USER } },
      }),
      'validation_failed',
    );
    expect(asked).toEqual([WS_A, WS_B]);
    expect(await store.listAssignees({ workspaceId: WS_A })).toContainEqual(
      expect.objectContaining({ kind: 'member', id: USER, name: 'Ben' }),
    );
  });

  it('checks Agent assignees against the agents list and names them from it', async () => {
    const store = new InMemoryMemoryStore({
      defaultActor: actor,
      workspaceId: WS_A,
      agents: () => [{ agentConnectionId: AGENT_B, name: 'Codex' }],
    });
    const task = await store.commitChange({
      change: {
        kind: 'create',
        type: 'task',
        title: 'Review',
        assignee: { agentConnectionId: AGENT_B, name: 'Whatever the caller says' },
      },
    });
    expect(task.record.assigneeAgentConnectionId).toBe(AGENT_B);
    expect(task.record.fields.assignee).toBe('Codex');
    await expectMemoryError(
      store.commitChange({
        change: {
          kind: 'create',
          type: 'task',
          title: 'Unknown Agent',
          assignee: { agentConnectionId: 'not-in-this-workspace', name: 'Ghost' },
        },
      }),
      'validation_failed',
    );
    const options = await store.listAssignees();
    expect(options.filter((option) => option.kind === 'agent')).toEqual([
      { kind: 'agent', id: AGENT_B, name: 'Codex', taskCount: 1 },
    ]);
  });

  it('runs authorizeWrite once per write, a batch counting as one, and writes as its actor', async () => {
    const calls: Array<{ workspaceId: string; actor: NormalizedActor }> = [];
    const store = new InMemoryMemoryStore({
      defaultActor: actor,
      workspaceId: WS_A,
      authorizeWrite: (workspaceId, who) => {
        calls.push({ workspaceId, actor: who });
        return { ...who, userId: USER };
      },
    });
    const note = await store.commitChange({
      change: { kind: 'create', type: 'note', title: 'Checked' },
    });
    expect(note.record.createdByUserId).toBe(USER);
    await store.commitBatch({
      operations: [
        { action: 'create', change: { kind: 'create', type: 'note', title: 'One' } },
        { action: 'create', change: { kind: 'create', type: 'note', title: 'Two' } },
        { action: 'sprint_create', input: { name: 'Sprint' } },
      ],
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ workspaceId: WS_A, actor: { agentConnectionId: AGENT_A } });
    await store.search({});
    expect(calls).toHaveLength(2);
  });

  it('refuses a write when authorizeWrite throws, and writes nothing', async () => {
    const store = new InMemoryMemoryStore({
      defaultActor: actor,
      workspaceId: WS_A,
      authorizeWrite: () => {
        throw new MemoryError('validation_failed', 'This Agent may not write here.', {});
      },
    });
    await expectMemoryError(
      store.commitChange({ change: { kind: 'create', type: 'note', title: 'Refused' } }),
      'validation_failed',
    );
    await expectMemoryError(store.createSprint({ name: 'Refused' }), 'validation_failed');
    expect((await store.search({})).items).toHaveLength(0);
  });
});
