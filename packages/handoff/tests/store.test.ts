import { afterEach, describe, expect, it } from 'vitest';
import { type HandoffStore } from '../src/index.js';
import { STORES } from './helpers.js';

const T0 = new Date('2026-12-16T10:00:00Z');
const later = (ms: number) => new Date(T0.getTime() + ms);

describe.each(STORES)('$name store', ({ make }) => {
  let store: HandoffStore;
  afterEach(async () => {
    await store.close();
  });

  async function approvedTask() {
    const target = await store.createTarget({
      agentConnectionId: 'runner',
      provider: 'claude_code_routine',
      fireUrl: 'https://example.invalid/fire',
      now: T0,
    });
    await store.grant({ targetId: target.id, granteeAgentConnectionId: 'waker' });
    const task = (await store.createTask({
      dispatchTargetId: target.id,
      createdByAgentConnectionId: 'waker',
      title: 'Title',
      instructions: 'Do it',
      status: 'approved',
      now: T0,
    }))!;
    return { target, task };
  }

  it('denies by default and keeps grants idempotent', async () => {
    store = make();
    const target = await store.createTarget({
      agentConnectionId: 'runner',
      provider: 'signed_webhook',
      fireUrl: 'http://localhost/wake',
    });
    expect(await store.isGranted(target.id, 'waker')).toBe(false);
    const first = await store.grant({ targetId: target.id, granteeAgentConnectionId: 'waker' });
    const second = await store.grant({ targetId: target.id, granteeAgentConnectionId: 'waker' });
    expect(second).toEqual(first);
    expect(await store.listGrants(target.id)).toHaveLength(1);
    expect(await store.revoke({ targetId: target.id, granteeAgentConnectionId: 'waker' })).toBe(
      true,
    );
    expect(await store.isGranted(target.id, 'waker')).toBe(false);
  });

  it('moves draft -> approved -> claimed -> fired -> running -> succeeded', async () => {
    store = make();
    const target = await store.createTarget({
      agentConnectionId: 'runner',
      provider: 'claude_code_routine',
      fireUrl: 'https://example.invalid/fire',
    });
    await store.grant({ targetId: target.id, granteeAgentConnectionId: 'waker' });
    const draft = (await store.createTask({
      dispatchTargetId: target.id,
      createdByAgentConnectionId: 'waker',
      instructions: 'x',
    }))!;
    expect(draft.status).toBe('draft');
    expect(
      await store.claimTask({
        taskId: draft.id,
        callerAgentConnectionId: 'waker',
        claimDeadlineAt: later(1),
      }),
    ).toEqual({ ok: false, reason: 'not_approved' });
    expect((await store.approveTask(draft.id))?.status).toBe('approved');
    expect(await store.approveTask(draft.id)).toBeUndefined();

    const claim = await store.claimTask({
      taskId: draft.id,
      callerAgentConnectionId: 'waker',
      claimDeadlineAt: later(900_000),
      now: T0,
    });
    expect(claim.ok && claim.task).toMatchObject({
      status: 'claimed',
      claimedByAgentConnectionId: 'waker',
    });
    expect((await store.listFireAttempts(draft.id)).map((a) => a.outcome)).toEqual(['reserved']);

    const fired = await store.finishClaim(draft.id, {
      status: 'fired',
      providerSessionId: 's',
      providerSessionUrl: 'https://claude.ai/code/s',
      deadlineAt: later(7_200_000),
    });
    expect(fired).toMatchObject({ status: 'fired', providerSessionId: 's' });
    expect((await store.listFireAttempts(draft.id)).map((a) => a.outcome)).toEqual(['accepted']);
    expect(
      await store.finishClaim(draft.id, { status: 'failed', failureReason: 'x' }),
    ).toBeUndefined();

    expect((await store.markRunning(draft.id))?.status).toBe('running');
    expect(await store.markRunning(draft.id)).toBeUndefined();
    const reported = await store.reportResult({
      taskId: draft.id,
      status: 'succeeded',
      result: { summary: 'ok' },
      prUrl: 'https://example.invalid/pr/1',
      failureReason: null,
    });
    expect(reported).toMatchObject({ status: 'succeeded', result: { summary: 'ok' } });
    expect(
      await store.reportResult({
        taskId: draft.id,
        status: 'failed',
        result: null,
        prUrl: null,
        failureReason: null,
      }),
    ).toBeUndefined();
  });

  it('claims exactly once and refuses without a grant', async () => {
    store = make();
    const { task } = await approvedTask();
    expect(
      await store.claimTask({
        taskId: task.id,
        callerAgentConnectionId: 'stranger',
        claimDeadlineAt: later(1),
      }),
    ).toEqual({ ok: false, reason: 'not_granted' });
    expect((await store.getTask(task.id))?.status).toBe('approved');
    expect(
      (
        await store.claimTask({
          taskId: task.id,
          callerAgentConnectionId: 'waker',
          claimDeadlineAt: later(1),
        })
      ).ok,
    ).toBe(true);
    expect(
      await store.claimTask({
        taskId: task.id,
        callerAgentConnectionId: 'waker',
        claimDeadlineAt: later(1),
      }),
    ).toEqual({ ok: false, reason: 'already_claimed' });
    expect(await store.listFireAttempts(task.id)).toHaveLength(1);
  });

  it('never returns a fire_unknown task to approved (never retried)', async () => {
    store = make();
    const { task } = await approvedTask();
    await store.claimTask({
      taskId: task.id,
      callerAgentConnectionId: 'waker',
      claimDeadlineAt: later(1),
    });
    const unknown = await store.finishClaim(task.id, {
      status: 'fire_unknown',
      failureReason: 'timeout',
      deadlineAt: later(7_200_000),
    });
    expect(unknown?.status).toBe('fire_unknown');
    expect(
      await store.claimTask({
        taskId: task.id,
        callerAgentConnectionId: 'waker',
        claimDeadlineAt: later(1),
      }),
    ).toEqual({ ok: false, reason: 'already_claimed' });
    expect(await store.approveTask(task.id)).toBeUndefined();
    expect(await store.markRunning(task.id)).toBeUndefined();
    // It can still be reported, or time out.
    expect(
      (
        await store.reportResult({
          taskId: task.id,
          status: 'succeeded',
          result: null,
          prUrl: null,
          failureReason: null,
        })
      )?.status,
    ).toBe('succeeded');
  });

  it('times out open tasks past their deadline, once', async () => {
    store = make();
    const { task } = await approvedTask();
    await store.claimTask({
      taskId: task.id,
      callerAgentConnectionId: 'waker',
      claimDeadlineAt: later(1_000),
      now: T0,
    });
    expect(await store.sweepTimedOut({ now: later(999) })).toEqual([]);
    expect(await store.sweepTimedOut({ now: later(1_001) })).toEqual([task.id]);
    expect(await store.sweepTimedOut({ now: later(2_000) })).toEqual([]);
    expect((await store.getTask(task.id))?.status).toBe('timed_out');
    expect(
      await store.reportResult({
        taskId: task.id,
        status: 'succeeded',
        result: null,
        prUrl: null,
        failureReason: null,
      }),
    ).toBeUndefined();
  });

  it('leaves approved and terminal tasks alone in the sweep', async () => {
    store = make();
    const { task } = await approvedTask();
    expect(await store.sweepTimedOut({ now: later(10 ** 9) })).toEqual([]);
    expect((await store.getTask(task.id))?.status).toBe('approved');
  });

  it('queues one finished delivery when the waker has a webhook', async () => {
    store = make();
    await store.putResultWebhook({ agentConnectionId: 'waker', url: 'http://localhost/hook' });
    const { task } = await approvedTask();
    await store.claimTask({
      taskId: task.id,
      callerAgentConnectionId: 'waker',
      claimDeadlineAt: later(1),
    });
    await store.finishClaim(task.id, { status: 'failed', failureReason: 'provider_auth' });
    const deliveries = await store.listDeliveries({ dispatchTaskId: task.id });
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({
      event: 'dispatch_task.finished',
      status: 'pending',
      attempts: 0,
    });
  });

  it('retries a delivery with backoff, then fails it for good', async () => {
    store = make();
    await store.putResultWebhook({ agentConnectionId: 'waker', url: 'http://localhost/hook' });
    const test = (await store.enqueueTestDelivery('waker', T0))!;
    let now = T0;
    const statuses: string[] = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const [claimed] = await store.claimDueDeliveries({ now, limit: 5 });
      expect(claimed?.id).toBe(test.id);
      expect(await store.claimDueDeliveries({ now, limit: 5 })).toEqual([]);
      statuses.push(
        await store.recordDeliveryAttempt({
          delivery: claimed!,
          outcome: { kind: 'retryable', httpStatus: 503, error: 'http_5xx' },
          now,
        }),
      );
      now = new Date(now.getTime() + 301_000);
    }
    expect(statuses).toEqual(['pending', 'pending', 'pending', 'failed']);
    expect((await store.getResultWebhook('waker'))?.lastDeliveryStatus).toBe('failed');
  });

  it('keeps task history when a target is removed', async () => {
    store = make();
    const { target, task } = await approvedTask();
    expect(await store.deleteTarget(target.id)).toBe(true);
    expect((await store.getTask(task.id))?.dispatchTargetId).toBeNull();
    expect(await store.listGrants(target.id)).toEqual([]);
  });

  it('refuses calls after close', async () => {
    store = make();
    await store.close();
    await expect(store.listTargets()).rejects.toMatchObject({ code: 'store_closed' });
    store = make();
  });
});
