# Agent Handoff walkthrough

This walks through Agent Handoff end to end: Claude Code hands a task to a Claude Code routine, and the result comes back to a local receiver, signed and verified. A runner on your own machine works the same way and is covered at the end. For the concepts and the API, see [`@unisoul-ai/handoff`](../packages/handoff) and [`@unisoul-ai/handoff-protocol`](../packages/handoff-protocol).

A **target** is the Agent that does the work and how to wake it: a Claude Code routine (experimental) or any runner behind a signed webhook. A **grant** lets an Agent hand that target tasks. Only the task id is sent; the runner reads the instructions with `read_task` and reports once with `report_result`. If a wake request may have reached the runner (`fire_unknown`), the task is never fired again. Results arrive at your webhook signed with HMAC-SHA256.

## 1. Add the routine as a target

Create the routine in Claude Code and copy its fire URL and token. A routine is woken with only the task id (`{"text": "<task id>"}`) and runs in the cloud, where it can't reach your local `unisoul mcp` to call `read_task`. So the routine's own saved prompt has to say what work to do; Unisoul tells it when, not what. The token is read from the environment and kept owner-only in `~/.unisoul/handoff-secrets/`.

```sh
export UNISOUL_ROUTINE_TOKEN=...
unisoul handoff targets add --agent nightly-routine --provider claude-routine \
  --fire-url https://api.anthropic.com/v1/claude_code/routines/trig_.../fire
```

## 2. Grant Claude Code and set a result webhook

Claude Code's MCP `clientInfo` name is `claude-code`. Let it hand the routine tasks, and send its results to a local receiver. The signing secret is printed once.

```sh
unisoul handoff grants add <target-id> claude-code
unisoul handoff webhook set claude-code http://localhost:8787/results
```

The receiver verifies each result with `@unisoul-ai/handoff-protocol` only. Start it before you hand off a task, with the secret `webhook set` printed:

```sh
npm install @unisoul-ai/handoff-protocol
SECRET=whsec_... node receiver.mjs
```

```js
// receiver.mjs
import { createServer } from 'node:http';
import { verify } from '@unisoul-ai/handoff-protocol';

createServer((req, res) => {
  let rawBody = '';
  req.on('data', (chunk) => (rawBody += chunk));
  req.on('end', async () => {
    const result = await verify({ secret: process.env.SECRET, rawBody, headers: req.headers });
    console.log(result.ok ? result.payload : `rejected: ${result.reason}`);
    res.writeHead(result.ok ? 200 : 400).end();
  });
}).listen(8787);
```

## 3. Hand off a task

In Claude Code (with `unisoul mcp` added), ask: "Hand tonight's run to the nightly routine." Claude Code calls `dispatch_task`, and the routine is fired with `{"text": "<task id>"}`.

Or from the shell:

```sh
unisoul handoff dispatch <target-id> --as claude-code --instructions "..."
```

## 4. Record the result

The routine runs in the cloud and cannot reach your local MCP server, so record its result here. A runner on this machine would call `read_task` and `report_result` itself.

```sh
unisoul handoff report <task-id> --status succeeded --summary "Fixed the race" \
  --pr-url https://github.com/you/repo/pull/42
```

`receiver.mjs` prints the verified `dispatch_task.finished` payload.

## A runner on your own machine

Use `--provider webhook --fire-url http://localhost:<port>/wake`. `targets add` prints the target's signing secret once. The runner must be listening before you dispatch: a wake that can't be delivered leaves the task `fire_unknown`, and it is never fired again. The runner receives a signed `dispatch_task.wake` event, verifies it with the same package and the target's signing secret, and calls `read_task` and `report_result` through `unisoul mcp` with `UNISOUL_AGENT_ID` set to its target's Agent name. Unlike a cloud routine, it reads the full instructions with `read_task`.

Add `--name Cody` and Claude Code can hand it work by name: `dispatch_task` takes `target` (a name, slug or id) or `target_id`.

### Webhook receiver guide

The wake is one `POST` with these headers and a small JSON body:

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

1. Verify the HMAC-SHA256 signature with `verify` from `@unisoul-ai/handoff-protocol`, as in `receiver.mjs` above, using the target's signing secret.
2. Check the event if one URL also receives results: `dispatch_task.wake` is work to do, `dispatch_task.finished` is the result of work you handed off. The two have separate secrets, so pick the secret by `X-Unisoul-Event` before you verify.
3. Answer 2xx at once, then start the work. A wake that times out is never sent again.
4. Call `read_task` with the `task_id`. When `profile_slug` is set, several Agent profiles share the connection: pass it as `profile` on a server that supports profiles (hosted Unisoul). The local tools have none.
5. Do the work, then call `report_result` once.

While the task is open, the runner can't hand a task back to the Agent that woke it (`ping_loop_detected`): report the result instead. It can still hand work on to a third Agent. A code example is in the [`@unisoul-ai/handoff` README](../packages/handoff/README.md#webhook-receiver-guide).
