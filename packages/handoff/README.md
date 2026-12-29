# @unisoul-ai/handoff

Agent Handoff: one Agent hands a task to another, for example a Claude Code routine, and gets the result back. Targets, grants and a task lifecycle that never fires the same task twice, in one local SQLite file, with no Unisoul account.

## Install

```sh
npm install @unisoul-ai/handoff
```

Node.js 22.16 or later (it uses the built-in `node:sqlite`). ESM only. Licensed under Apache-2.0.

Most people use handoff through the [local MCP server](../mcp-local) (`dispatch_task`, `get_dispatch_task`, `read_task` and `report_result`) and the [CLI](../cli) (`unisoul handoff ...`). Both use `~/.unisoul/handoff.db` by default.

For an end-to-end example (Claude Code hands a task to a Claude Code routine, and a local receiver verifies the result), see the [Handoff walkthrough](https://github.com/unisoul-ai/unisoul/blob/main/docs/handoff-walkthrough.md).

## How it works

- A **target** is a runner Agent and how to wake it: a Claude Code routine (`claude_code_routine`, experimental) or any HTTP endpoint (`signed_webhook`). The target's `agentConnectionId` is the runner: the only Agent that may read and report its tasks.
- A **grant** lets one Agent hand tasks to one target. Deny by default. The grant is the approval, so a granted Agent's task is created `approved` and fired in the same call.
- The **fire** sends the task id, never the instructions (a signed webhook also gets the target's id, name and profile slug). The runner reads the title and instructions with `read_task` and reports once with `report_result`.
- A **result webhook** per sending Agent receives a signed `dispatch_task.finished` event when the task ends. Verify it with [`@unisoul-ai/handoff-protocol`](../handoff-protocol).

### Task lifecycle

```
draft -> approved -> claimed -> fired -> running -> succeeded | failed | timed_out
                             \-> fire_unknown -------^
                             \-> failed (the provider refused the fire)
```

- **Claim once.** A task leaves `approved` through exactly one atomic claim, which checks the grant again and records a fire attempt. Two processes cannot both fire it.
- **Never retry.** If the fire request times out or the connection drops, the task is `fire_unknown`: the runner may have started. It is never fired again. It can still be reported, or it times out. Only a task refused before the claim (for example no token) stays `approved` and can be dispatched again by id.
- **Deadlines.** A claim gets a 15 minute deadline; a fired task gets 2 hours. `expireTasks()` moves open tasks past their deadline to `timed_out` and queues the result webhook.
- A 401 or 403 from the provider fails the task and marks the target `reauth_required` until a new token is saved.

## Providers

| Provider              | Request                                                                                                                                                                                                                  | Accepted when                   |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------- |
| `claude_code_routine` | `POST` to `https://api.anthropic.com/v1/claude_code/routines/trig_.../fire` with `{"text": "<task id>"}`, the routine token as a bearer and the experimental `anthropic-beta: experimental-cc-routine-2026-04-01` header | 2xx with `type: "routine_fire"` |
| `signed_webhook`      | `POST` of a signed `dispatch_task.wake` event (`task_id`, `target_id`, and `target_name` and `profile_slug` when set) to any `https://` URL, or `http://` to localhost                                                   | any 2xx                         |

The Claude Code routine fire endpoint is experimental and may change. Both providers check the URL before any request, never follow a redirect (so a token or signature cannot move to another host) and never retry. 401/403 is `rejected_auth`, 404 `rejected_not_found`, 429 `rejected_rate_limited`, any other non-2xx `rejected_other`; a timeout, a dropped connection or an unexpected 2xx body is `fire_unknown`.

## Naming a target

`dispatch` (and the `dispatch_task` tool) takes a `targetId`, or a `target` with a name, slug or id, so an Agent can hand work to "Cody" without knowing the id:

```ts
await handoff.dispatch({
  callerAgentConnectionId: 'claude-code',
  target: 'cody',
  instructions: 'Review the open PR.',
});
```

An exact id wins, then a slug, then a name; slugs and names ignore case. Only targets the caller is granted are searched, so any other target is refused as `not_granted`, whether or not it exists. If several match, the dispatch is refused with `ambiguous_target` and `choices` (`target_id`, `name`, `slug`, `provider`, and `profile_slug` when set), never a URL or secret. `listTargetsForCaller(agent)` returns the same summaries for every granted target, and `resolveTargetForCaller(agent, ref)` resolves without dispatching.

## Loop protection

Two checks run before a new task is created. Neither leaves a task behind.

- `self_dispatch_not_allowed`: the target wakes the caller itself (the same Agent and the same Agent profile). Two profiles on one connection may hand work to each other.
- `ping_loop_detected`: the target's Agent has an open task aimed at the caller, so waking it back would start a loop. Report the result of that task instead. A chain (A to B to C) is fine. Once the open task is reported or times out, the check passes. Between two profiles on one connection this needs a store that keeps the sender's profile on the task; the local stores do not.

## Webhook receiver guide

A `signed_webhook` target wakes any HTTP endpoint you run. The wake is one `POST` with these headers and a small JSON body:

```
X-Unisoul-Event: dispatch_task.wake
X-Unisoul-Delivery: <delivery id>
X-Unisoul-Timestamp: <Unix seconds>
X-Unisoul-Signature: sha256=<hex>
Unisoul-Signature: t=<Unix seconds>,v1=<hex>
```

```json
{
  "event": "dispatch_task.wake",
  "task_id": "<task id>",
  "target_id": "<target id>",
  "target_name": "Cody",
  "profile_slug": "cody"
}
```

`target_name` and `profile_slug` are left out when the target has none. The body never carries the instructions, a URL, a token or a secret.

To handle it:

1. **Verify** the HMAC-SHA256 signature over the raw body with [`@unisoul-ai/handoff-protocol`](../handoff-protocol) and the target's signing secret. Do not act on a request that fails.
2. **Check the event.** One URL can receive both kinds: `dispatch_task.wake` is work to do, `dispatch_task.finished` is the result of work you handed off. Never start work on `finished`. A target and a result webhook have separate secrets, so pick the secret by `X-Unisoul-Event`; `verify` then checks that header against the signed body.
3. **Answer 2xx at once**, then work. A slow answer leaves the task `fire_unknown`, and a wake is never sent again.
4. **Call `read_task`** with the `task_id` to get the instructions. When `profile_slug` is set, several Agent profiles share the connection: pass it as `profile` if your server's `read_task` takes one (hosted Unisoul). The local tools have no profiles.
5. **Do the work**, then **call `report_result`** once with `succeeded` or `failed` and a short summary.

```ts
import { verify } from '@unisoul-ai/handoff-protocol';

export async function POST(request: Request): Promise<Response> {
  const secret =
    request.headers.get('X-Unisoul-Event') === 'dispatch_task.wake'
      ? process.env.WAKE_SECRET! // printed when the target was added
      : process.env.RESULT_SECRET!; // printed when the result webhook was set
  const result = await verify({ secret, rawBody: await request.text(), headers: request.headers });
  if (!result.ok) return new Response(result.reason, { status: 400 });

  if (result.payload.event === 'dispatch_task.wake') {
    const { task_id, profile_slug } = result.payload;
    startAgent({ taskId: task_id, profile: profile_slug ?? undefined }); // yours: do not await it
  } else if (result.payload.event === 'dispatch_task.finished') {
    recordResult(result.payload); // yours
  }
  return new Response(null, { status: 202 });
}
```

## Tokens and secrets

You supply your own routine token. Tokens and webhook signing secrets are never written to the database, never logged and never returned by a tool. `FileSecretStore` keeps one file per secret in `~/.unisoul/handoff-secrets/` (inside `$UNISOUL_HOME` when set): the folder is 0700 and each file 0600, written owner-only before any content goes in. File names are hashes, never the secret. The default `handoff.db` and its WAL files are 0600 too. Log lines carry ids, HTTP statuses and outcome classes only.

## API

```ts
import { openLocalHandoff, startHandoffRunner } from '@unisoul-ai/handoff';

const handoff = openLocalHandoff(); // ~/.unisoul/handoff.db + ~/.unisoul/handoff-secrets/

const { target } = await handoff.addTarget({
  agentConnectionId: 'nightly-routine',
  provider: 'claude_code_routine',
  fireUrl: 'https://api.anthropic.com/v1/claude_code/routines/trig_.../fire',
  token: process.env.UNISOUL_ROUTINE_TOKEN!,
});
await handoff.grant(target.id, 'claude-code');
const { secret } = await handoff.setResultWebhook('claude-code', 'http://localhost:8787/results');

const sent = await handoff.dispatch({
  callerAgentConnectionId: 'claude-code',
  targetId: target.id,
  title: 'Fix the flaky test',
  instructions: 'Find the race in the setup and open a PR.',
});
// { taskId, status: 'fired', fired: true, outcome: 'accepted', providerSessionUrl }

const runner = startHandoffRunner(handoff); // expiry + result webhooks every 15 s, in-process
```

The runner side:

```ts
const task = await handoff.readTask(taskId, 'nightly-routine'); // fired -> running
await handoff.reportResult({
  taskId,
  runnerAgentConnectionId: 'nightly-routine',
  status: 'succeeded',
  summary: 'Fixed a race in the setup.',
  prUrl: 'https://github.com/example/repo/pull/1',
});
```

`InMemoryHandoffStore` and `InMemorySecretStore` behave the same without files, for tests. `handoffToolDefinitions()` and `callHandoffTool()` give the four Agent tools in MCP shape for any transport.

### The HandoffStore interface

Both stores implement `HandoffStore`, so another backend (for example a hosted database) can sit behind the same service. Every state change is one guarded, atomic transition that applies only from the expected status:

```ts
interface HandoffStore {
  createTarget(input: CreateTargetInput): Promise<HandoffTarget>;
  getTarget(id: string): Promise<HandoffTarget | undefined>;
  listTargets(): Promise<HandoffTarget[]>;
  listTargetsGrantedTo?(granteeAgentConnectionId: string): Promise<HandoffTarget[]>;
  deleteTarget(id: string): Promise<boolean>;
  setTargetCredentialStatus(
    id: string,
    status: HandoffCredentialStatus,
  ): Promise<HandoffTarget | undefined>;

  grant(input: {
    targetId: string;
    granteeAgentConnectionId: string;
    grantedByUserId?: string | null;
  }): Promise<HandoffGrant>;
  revoke(input: { targetId: string; granteeAgentConnectionId: string }): Promise<boolean>;
  listGrants(targetId: string): Promise<HandoffGrant[]>;
  isGranted(targetId: string, granteeAgentConnectionId: string): Promise<boolean>;

  createTask(input: CreateTaskInput): Promise<HandoffTask | undefined>;
  getTask(id: string): Promise<HandoffTask | undefined>;
  listTasks(options?: ListTasksOptions): Promise<HandoffTask[]>;
  hasOpenTaskFromTo?(
    callerAgentConnectionId: string,
    runnerAgentConnectionId: string,
  ): Promise<boolean>;
  approveTask(
    id: string,
    now?: Date,
    approvedByUserId?: string | null,
  ): Promise<HandoffTask | undefined>;
  claimTask(input: {
    taskId: string;
    callerAgentConnectionId: string;
    claimDeadlineAt: Date;
    now?: Date;
  }): Promise<ClaimTaskResult>;
  finishClaim(id: string, input: FinishClaimInput, now?: Date): Promise<HandoffTask | undefined>;
  markRunning(id: string, now?: Date): Promise<HandoffTask | undefined>;
  reportResult(input: {
    taskId: string;
    status: 'succeeded' | 'failed';
    result: Record<string, unknown> | null;
    prUrl: string | null;
    failureReason: string | null;
    now?: Date;
  }): Promise<HandoffTask | undefined>;
  failTaskFromProviderEvent?(input: {
    providerSessionId: string;
    failureReason: string;
    result: Record<string, unknown>;
    now?: Date;
  }): Promise<HandoffTask | undefined>;
  sweepTimedOut(input?: { now?: Date; limit?: number }): Promise<string[]>;
  noteRefusal(id: string, reason: string, now?: Date): Promise<boolean>;
  listFireAttempts(taskId: string): Promise<HandoffFireAttempt[]>;

  putResultWebhook(input: {
    agentConnectionId: string;
    url: string;
    now?: Date;
  }): Promise<HandoffResultWebhook>;
  saveResultWebhook?(input: {
    agentConnectionId: string;
    url: string;
    secret: string;
    changedBy?: 'user' | 'agent';
    createdByUserId?: string | null;
    now?: Date;
  }): Promise<HandoffResultWebhook>;
  getResultWebhook(agentConnectionId: string): Promise<HandoffResultWebhook | undefined>;
  listResultWebhooks(): Promise<HandoffResultWebhook[]>;
  deleteResultWebhook(agentConnectionId: string): Promise<boolean>;
  enqueueTestDelivery(agentConnectionId: string, now?: Date): Promise<HandoffDelivery | undefined>;
  claimDueDeliveries(input: {
    now?: Date;
    limit?: number;
    leaseMs?: number;
  }): Promise<HandoffDelivery[]>;
  recordDeliveryAttempt(input: {
    delivery: HandoffDelivery;
    outcome: HandoffDeliveryAttemptOutcome;
    now?: Date;
  }): Promise<'delivered' | 'failed' | 'pending'>;
  listDeliveries(options?: { dispatchTaskId?: string }): Promise<HandoffDelivery[]>;
  resolveDelivery?(delivery: HandoffDelivery): Promise<ResolvedDelivery>;

  close(): Promise<void>;
}
```

Tokens and secrets sit behind a separate `SecretStore` (`getTargetToken`, `setTargetToken`, `deleteTargetToken`, `getWebhookSecret`, `setWebhookSecret`, `deleteWebhookSecret`, and optionally `getDeliverySecret`).

### Extension points

A service that runs Handoff for many people (such as the hosted Unisoul service) needs a few things a local install does not. Each is optional and off by default, so local behaviour does not change.

- **URL policy.** `new HandoffService({ urlPolicy: { fireUrl, webhookUrl } })` adds rules on top of the built-in ones, for example "public addresses only". A policy can only refuse a URL the built-in rules allow. It runs when a target or webhook is saved and again before every fire and delivery; at fire time a refusal comes before the claim, so the task stays `approved` (`reason: 'fire_url_not_allowed'`). A policy that throws refuses. A policy that could not check a URL just now (say its host did not resolve) can answer `{ ok: false, retryable: true }`: a result delivery is then retried later instead of failing, while saving and firing still refuse. A policy checks the URL, not the connection, so a hosted service that guards against DNS rebinding also passes a `fetchImpl` that checks the address it connects to.
- **Fire caps.** A store may refuse a claim with `rate_limited_target` or `rate_limited_workspace` and a `retryAfterMs`. The task stays `approved`, nothing is sent, and the dispatch result carries `retryAfterMs` (`retry_after_ms` in the tool).
- **Dispatch events.** `onEvent` gets one `dispatch_refused` or `dispatch_attempted` event per dispatch, with ids and outcome classes only, for an audit trail. An error it throws is logged and ignored.
- **Delivery events.** `onDeliveryAttempt` gets one `delivery_attempted` event per result webhook attempt in `deliverResults`, with ids, the HTTP status, the outcome class and the delivery's new status, for structured logs. It is waited on for at most a second, because the rows of one claim share a lease, so keep it quick; an error it throws is logged and ignored.
- **People and Agent profiles.** `addTarget`, `grant`, `approve` and `dispatch` take optional `createdByUserId`, `grantedByUserId`, `approvedByUserId` and `agentProfileId`, and pass them to the store. The local stores do not keep them. `addTarget` also takes the runner's `agentProfileId` and `profileSlug`, which the local stores do keep.
- **Target lookup and loop checks.** `listTargetsGrantedTo` is an optional faster form of `listTargets` plus `isGranted`. `hasOpenTaskFromTo` powers `ping_loop_detected`; a store without it skips that check between two Agents.
- **Delivery routing.** A store can route a delivery itself (`resolveDelivery`: where it goes and which profile the payload names) and a `SecretStore` can sign it with its own secret (`getDeliverySecret`).
- **Webhook and secret in one write.** A store that keeps the signing secret on the webhook row implements `saveResultWebhook`; the service then never writes the secret to its `SecretStore`, so that `SecretStore` must read it back from the row (`getWebhookSecret` or `getDeliverySecret`). `setResultWebhook` also takes a caller's own secret (at least 32 characters).
- **Provider events.** `failFromProviderEvent({ providerSessionId, failureReason, summary })` fails the live task of a provider session at once, for example when a Claude Code hook reports that the run stopped. Knowing the session id is the only proof, so a host that takes these events from the network should accept only fixed reasons and summaries and rate-limit the endpoint. The local stores support it; `providerSessionIdVariants` matches the `cse_` and `session_` forms of one session.

## Local identities

Locally an Agent is a name, for example the MCP host's `clientInfo.name` (`claude-code`) or `UNISOUL_AGENT_ID`. Hosts assert their own names, so grants are a guardrail between your own Agents, not a security boundary.
