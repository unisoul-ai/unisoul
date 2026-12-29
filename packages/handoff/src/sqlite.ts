/**
 * A handoff store in one SQLite file through Node's built-in `node:sqlite`.
 * Table and column names match the hosted service. Tokens and webhook
 * secrets are never stored here; see `FileSecretStore`.
 */
import { chmodSync, closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import type * as NodeSqlite from 'node:sqlite';
import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite';
import type { HandoffBackend } from './backend.js';
import { LocalHandoffStore, type LocalHandoffStoreOptions } from './local-store.js';
import { defaultHandoffDbPath, isUnderUnisoulHome } from './paths.js';
import type { ListTasksOptions } from './store.js';
import {
  HANDOFF_TASK_OPEN_STATUSES,
  type HandoffDelivery,
  type HandoffFireAttempt,
  type HandoffGrant,
  type HandoffResultWebhook,
  type HandoffTarget,
  type HandoffTask,
} from './types.js';

/** Schema version stored in `PRAGMA user_version`. */
export const HANDOFF_SQLITE_SCHEMA_VERSION = 2;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS dispatch_targets (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  agent_connection_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('claude_code_routine', 'signed_webhook')),
  fire_url TEXT NOT NULL,
  name TEXT,
  slug TEXT,
  agent_profile_id TEXT,
  profile_slug TEXT,
  credential_status TEXT NOT NULL DEFAULT 'active'
    CHECK (credential_status IN ('active', 'reauth_required', 'revoked')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS dispatch_grants (
  dispatch_target_id TEXT NOT NULL REFERENCES dispatch_targets (id) ON DELETE CASCADE,
  grantee_agent_connection_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (dispatch_target_id, grantee_agent_connection_id)
);

CREATE TABLE IF NOT EXISTS dispatch_tasks (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  dispatch_target_id TEXT REFERENCES dispatch_targets (id) ON DELETE SET NULL,
  created_by_agent_connection_id TEXT,
  title TEXT,
  instructions TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN (
    'draft', 'approved', 'claimed', 'fired', 'running',
    'succeeded', 'failed', 'timed_out', 'fire_unknown')),
  approved_at TEXT,
  claimed_at TEXT,
  claimed_by_agent_connection_id TEXT,
  fired_at TEXT,
  provider_session_id TEXT,
  provider_session_url TEXT,
  deadline_at TEXT,
  result TEXT,
  result_pr_url TEXT,
  reported_at TEXT,
  failure_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS dispatch_tasks_target_status_idx
  ON dispatch_tasks (dispatch_target_id, status, created_at);
CREATE INDEX IF NOT EXISTS dispatch_tasks_deadline_idx
  ON dispatch_tasks (deadline_at) WHERE status IN ('claimed', 'fired', 'running', 'fire_unknown');

CREATE TABLE IF NOT EXISTS dispatch_fire_attempts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  dispatch_target_id TEXT REFERENCES dispatch_targets (id) ON DELETE SET NULL,
  dispatch_task_id TEXT REFERENCES dispatch_tasks (id) ON DELETE SET NULL,
  caller_agent_connection_id TEXT,
  outcome TEXT NOT NULL DEFAULT 'reserved'
    CHECK (outcome IN ('reserved', 'accepted', 'provider_error', 'fire_unknown')),
  attempted_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS dispatch_fire_attempts_task_idx ON dispatch_fire_attempts (dispatch_task_id);

CREATE TABLE IF NOT EXISTS dispatch_result_webhooks (
  agent_connection_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  url TEXT NOT NULL,
  last_delivery_status TEXT,
  last_delivery_at TEXT,
  last_delivery_http_status INTEGER,
  last_delivery_event TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS dispatch_result_webhook_deliveries (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  agent_connection_id TEXT NOT NULL,
  dispatch_task_id TEXT REFERENCES dispatch_tasks (id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL,
  last_http_status INTEGER,
  last_error TEXT,
  delivered_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (dispatch_task_id, event)
);
CREATE INDEX IF NOT EXISTS dispatch_result_webhook_deliveries_due_idx
  ON dispatch_result_webhook_deliveries (next_attempt_at) WHERE status = 'pending';
`;

/** Columns added after version 1. `CREATE TABLE IF NOT EXISTS` leaves an older table as it was. */
const ADDED_COLUMNS: readonly [table: string, column: string][] = [
  ['dispatch_targets', 'slug'],
  ['dispatch_targets', 'agent_profile_id'],
  ['dispatch_targets', 'profile_slug'],
];

type Row = Record<string, unknown>;
type Kind = 'text' | 'date' | 'int' | 'json';
type Columns = Record<string, [column: string, kind: Kind]>;

const TARGET: Columns = {
  id: ['id', 'text'],
  workspaceId: ['workspace_id', 'text'],
  agentConnectionId: ['agent_connection_id', 'text'],
  provider: ['provider', 'text'],
  fireUrl: ['fire_url', 'text'],
  name: ['name', 'text'],
  slug: ['slug', 'text'],
  agentProfileId: ['agent_profile_id', 'text'],
  profileSlug: ['profile_slug', 'text'],
  credentialStatus: ['credential_status', 'text'],
  createdAt: ['created_at', 'date'],
  updatedAt: ['updated_at', 'date'],
};
const GRANT: Columns = {
  dispatchTargetId: ['dispatch_target_id', 'text'],
  granteeAgentConnectionId: ['grantee_agent_connection_id', 'text'],
  createdAt: ['created_at', 'date'],
};
const TASK: Columns = {
  id: ['id', 'text'],
  workspaceId: ['workspace_id', 'text'],
  dispatchTargetId: ['dispatch_target_id', 'text'],
  createdByAgentConnectionId: ['created_by_agent_connection_id', 'text'],
  title: ['title', 'text'],
  instructions: ['instructions', 'text'],
  status: ['status', 'text'],
  approvedAt: ['approved_at', 'date'],
  claimedAt: ['claimed_at', 'date'],
  claimedByAgentConnectionId: ['claimed_by_agent_connection_id', 'text'],
  firedAt: ['fired_at', 'date'],
  providerSessionId: ['provider_session_id', 'text'],
  providerSessionUrl: ['provider_session_url', 'text'],
  deadlineAt: ['deadline_at', 'date'],
  result: ['result', 'json'],
  resultPrUrl: ['result_pr_url', 'text'],
  reportedAt: ['reported_at', 'date'],
  failureReason: ['failure_reason', 'text'],
  createdAt: ['created_at', 'date'],
  updatedAt: ['updated_at', 'date'],
};
const ATTEMPT: Columns = {
  id: ['id', 'text'],
  workspaceId: ['workspace_id', 'text'],
  dispatchTargetId: ['dispatch_target_id', 'text'],
  dispatchTaskId: ['dispatch_task_id', 'text'],
  callerAgentConnectionId: ['caller_agent_connection_id', 'text'],
  outcome: ['outcome', 'text'],
  attemptedAt: ['attempted_at', 'date'],
};
const WEBHOOK: Columns = {
  agentConnectionId: ['agent_connection_id', 'text'],
  workspaceId: ['workspace_id', 'text'],
  url: ['url', 'text'],
  lastDeliveryStatus: ['last_delivery_status', 'text'],
  lastDeliveryAt: ['last_delivery_at', 'date'],
  lastDeliveryHttpStatus: ['last_delivery_http_status', 'int'],
  lastDeliveryEvent: ['last_delivery_event', 'text'],
  createdAt: ['created_at', 'date'],
  updatedAt: ['updated_at', 'date'],
};
const DELIVERY: Columns = {
  id: ['id', 'text'],
  workspaceId: ['workspace_id', 'text'],
  agentConnectionId: ['agent_connection_id', 'text'],
  dispatchTaskId: ['dispatch_task_id', 'text'],
  event: ['event', 'text'],
  status: ['status', 'text'],
  attempts: ['attempts', 'int'],
  nextAttemptAt: ['next_attempt_at', 'date'],
  lastHttpStatus: ['last_http_status', 'int'],
  lastError: ['last_error', 'text'],
  deliveredAt: ['delivered_at', 'date'],
  createdAt: ['created_at', 'date'],
  updatedAt: ['updated_at', 'date'],
};

function toRow(columns: Columns, value: object): Record<string, SQLInputValue> {
  const record = value as Record<string, unknown>;
  const row: Record<string, SQLInputValue> = {};
  for (const [field, [column, kind]] of Object.entries(columns)) {
    const raw = record[field];
    row[`:${column}`] =
      raw === null || raw === undefined
        ? null
        : kind === 'date'
          ? (raw as Date).toISOString()
          : kind === 'json'
            ? JSON.stringify(raw)
            : (raw as SQLInputValue);
  }
  return row;
}

function fromRow<T>(columns: Columns, row: Row): T {
  const value: Record<string, unknown> = {};
  for (const [field, [column, kind]] of Object.entries(columns)) {
    const raw = row[column];
    value[field] =
      raw === null || raw === undefined
        ? null
        : kind === 'date'
          ? new Date(raw as string)
          : kind === 'json'
            ? JSON.parse(raw as string)
            : kind === 'int'
              ? Number(raw)
              : raw;
  }
  return value as T;
}

function insertSql(table: string, columns: Columns): string {
  const names = Object.values(columns).map(([column]) => column);
  return `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map((name) => `:${name}`).join(', ')})`;
}

function updateSql(table: string, columns: Columns, keys: string[]): string {
  const sets = Object.values(columns)
    .map(([column]) => column)
    .filter((column) => !keys.includes(column))
    .map((column) => `${column} = :${column}`);
  return `UPDATE ${table} SET ${sets.join(', ')} WHERE ${keys.map((key) => `${key} = :${key}`).join(' AND ')}`;
}

type SqliteModule = typeof NodeSqlite;

function loadSqlite(): SqliteModule {
  // Loaded on first use so importing this package never pulls in node:sqlite.
  const require = createRequire(import.meta.url);
  try {
    return require('node:sqlite') as SqliteModule;
  } catch (error) {
    throw new Error(
      `SqliteHandoffStore needs node:sqlite (Node 22.16 or newer). ${error instanceof Error ? error.message : ''}`.trim(),
      { cause: error },
    );
  }
}

function restrictToOwner(target: string, mode: number): void {
  try {
    chmodSync(target, mode);
  } catch {
    // Windows and some file systems do not support POSIX modes.
  }
}

const OPEN = HANDOFF_TASK_OPEN_STATUSES.map((status) => `'${status}'`).join(', ');

export class SqliteHandoffBackend implements HandoffBackend {
  readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  private depth = 0;

  constructor(path: string, options: { privateFiles?: boolean } = {}) {
    const { DatabaseSync } = loadSqlite();
    // Files under the Unisoul home are owner-only; a path the user chose elsewhere is left alone.
    const isPrivate = path !== ':memory:' && (options.privateFiles ?? isUnderUnisoulHome(path));
    if (path !== ':memory:') {
      const dir = dirname(path);
      if (isPrivate) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        restrictToOwner(dir, 0o700);
        if (!existsSync(path)) {
          try {
            closeSync(openSync(path, 'a', 0o600));
          } catch {
            // SQLite reports the real open error.
          }
        }
        restrictToOwner(path, 0o600);
      } else {
        mkdirSync(dir, { recursive: true });
      }
    }
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA busy_timeout = 5000');
    if (path !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL');
      if (isPrivate) {
        for (const suffix of ['', '-wal', '-shm']) {
          if (existsSync(path + suffix)) restrictToOwner(path + suffix, 0o600);
        }
      }
    }
    this.db.exec('PRAGMA foreign_keys = ON');
    this.migrate();
  }

  private migrate(): void {
    const version = Number(
      (this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
    );
    if (version > HANDOFF_SQLITE_SCHEMA_VERSION) {
      throw new Error(
        `This handoff database uses schema ${version}, newer than this version of @unisoul-ai/handoff understands (${HANDOFF_SQLITE_SCHEMA_VERSION}). Upgrade the package.`,
      );
    }
    if (version < HANDOFF_SQLITE_SCHEMA_VERSION) {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db.exec(SCHEMA);
        // Checked per column, so this is safe on a new file and when another
        // process migrated the file while this one waited for the lock.
        for (const [table, column] of ADDED_COLUMNS) {
          const existing = this.db.prepare(`PRAGMA table_info(${table})`).all() as Row[];
          if (!existing.some((row) => row.name === column)) {
            this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
          }
        }
        this.db.exec(`PRAGMA user_version = ${HANDOFF_SQLITE_SCHEMA_VERSION}`);
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    }
  }

  private prepare(sql: string): StatementSync {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  private one<T>(columns: Columns, sql: string, ...params: SQLInputValue[]): T | undefined {
    const row = this.prepare(sql).get(...params) as Row | undefined;
    return row ? fromRow<T>(columns, row) : undefined;
  }

  private many<T>(columns: Columns, sql: string, ...params: SQLInputValue[]): T[] {
    return (this.prepare(sql).all(...params) as Row[]).map((row) => fromRow<T>(columns, row));
  }

  private changes(sql: string, ...params: SQLInputValue[]): number {
    return Number(this.prepare(sql).run(...params).changes);
  }

  transaction<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    // IMMEDIATE takes the write lock up front, so two processes on one file serialise.
    this.db.exec('BEGIN IMMEDIATE');
    this.depth += 1;
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    } finally {
      this.depth -= 1;
    }
  }

  getTarget(id: string) {
    return this.one<HandoffTarget>(TARGET, 'SELECT * FROM dispatch_targets WHERE id = ?', id);
  }
  listTargets() {
    return this.many<HandoffTarget>(TARGET, 'SELECT * FROM dispatch_targets ORDER BY created_at');
  }
  insertTarget(target: HandoffTarget) {
    this.prepare(insertSql('dispatch_targets', TARGET)).run(toRow(TARGET, target));
  }
  updateTarget(target: HandoffTarget) {
    this.prepare(updateSql('dispatch_targets', TARGET, ['id'])).run(toRow(TARGET, target));
  }
  deleteTarget(id: string) {
    return this.changes('DELETE FROM dispatch_targets WHERE id = ?', id) > 0;
  }

  getGrant(targetId: string, grantee: string) {
    return this.one<HandoffGrant>(
      GRANT,
      'SELECT * FROM dispatch_grants WHERE dispatch_target_id = ? AND grantee_agent_connection_id = ?',
      targetId,
      grantee,
    );
  }
  listGrants(targetId: string) {
    return this.many<HandoffGrant>(
      GRANT,
      'SELECT * FROM dispatch_grants WHERE dispatch_target_id = ? ORDER BY created_at',
      targetId,
    );
  }
  insertGrant(grant: HandoffGrant) {
    this.prepare(insertSql('dispatch_grants', GRANT)).run(toRow(GRANT, grant));
  }
  deleteGrant(targetId: string, grantee: string) {
    return (
      this.changes(
        'DELETE FROM dispatch_grants WHERE dispatch_target_id = ? AND grantee_agent_connection_id = ?',
        targetId,
        grantee,
      ) > 0
    );
  }

  getTask(id: string) {
    return this.one<HandoffTask>(TASK, 'SELECT * FROM dispatch_tasks WHERE id = ?', id);
  }
  listTasks(options: ListTasksOptions) {
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    if (options.status !== undefined) {
      where.push('status = ?');
      params.push(options.status);
    }
    if (options.dispatchTargetId !== undefined) {
      where.push('dispatch_target_id = ?');
      params.push(options.dispatchTargetId);
    }
    if (options.createdByAgentConnectionId !== undefined) {
      where.push('created_by_agent_connection_id = ?');
      params.push(options.createdByAgentConnectionId);
    }
    params.push(options.limit ?? 50);
    return this.many<HandoffTask>(
      TASK,
      `SELECT * FROM dispatch_tasks ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      ...params,
    );
  }
  listOverdueTasks(now: Date, limit: number) {
    return this.many<HandoffTask>(
      TASK,
      `SELECT * FROM dispatch_tasks WHERE status IN (${OPEN}) AND deadline_at IS NOT NULL AND deadline_at < ? ORDER BY deadline_at LIMIT ?`,
      now.toISOString(),
      limit,
    );
  }
  insertTask(task: HandoffTask) {
    this.prepare(insertSql('dispatch_tasks', TASK)).run(toRow(TASK, task));
  }
  updateTask(task: HandoffTask) {
    this.prepare(updateSql('dispatch_tasks', TASK, ['id'])).run(toRow(TASK, task));
  }

  insertFireAttempt(attempt: HandoffFireAttempt) {
    this.prepare(insertSql('dispatch_fire_attempts', ATTEMPT)).run(toRow(ATTEMPT, attempt));
  }
  updateFireAttempt(attempt: HandoffFireAttempt) {
    this.prepare(updateSql('dispatch_fire_attempts', ATTEMPT, ['id'])).run(toRow(ATTEMPT, attempt));
  }
  listFireAttempts(taskId: string) {
    return this.many<HandoffFireAttempt>(
      ATTEMPT,
      'SELECT * FROM dispatch_fire_attempts WHERE dispatch_task_id = ? ORDER BY attempted_at',
      taskId,
    );
  }

  getWebhook(agentConnectionId: string) {
    return this.one<HandoffResultWebhook>(
      WEBHOOK,
      'SELECT * FROM dispatch_result_webhooks WHERE agent_connection_id = ?',
      agentConnectionId,
    );
  }
  listWebhooks() {
    return this.many<HandoffResultWebhook>(
      WEBHOOK,
      'SELECT * FROM dispatch_result_webhooks ORDER BY created_at',
    );
  }
  upsertWebhook(webhook: HandoffResultWebhook) {
    if (this.getWebhook(webhook.agentConnectionId)) {
      this.prepare(updateSql('dispatch_result_webhooks', WEBHOOK, ['agent_connection_id'])).run(
        toRow(WEBHOOK, webhook),
      );
    } else {
      this.prepare(insertSql('dispatch_result_webhooks', WEBHOOK)).run(toRow(WEBHOOK, webhook));
    }
  }
  deleteWebhook(agentConnectionId: string) {
    return (
      this.changes(
        'DELETE FROM dispatch_result_webhooks WHERE agent_connection_id = ?',
        agentConnectionId,
      ) > 0
    );
  }

  getDelivery(id: string) {
    return this.one<HandoffDelivery>(
      DELIVERY,
      'SELECT * FROM dispatch_result_webhook_deliveries WHERE id = ?',
      id,
    );
  }
  findDelivery(dispatchTaskId: string, event: string) {
    return this.one<HandoffDelivery>(
      DELIVERY,
      'SELECT * FROM dispatch_result_webhook_deliveries WHERE dispatch_task_id = ? AND event = ?',
      dispatchTaskId,
      event,
    );
  }
  listDeliveries(options: { dispatchTaskId?: string }) {
    return options.dispatchTaskId === undefined
      ? this.many<HandoffDelivery>(
          DELIVERY,
          'SELECT * FROM dispatch_result_webhook_deliveries ORDER BY created_at',
        )
      : this.many<HandoffDelivery>(
          DELIVERY,
          'SELECT * FROM dispatch_result_webhook_deliveries WHERE dispatch_task_id = ? ORDER BY created_at',
          options.dispatchTaskId,
        );
  }
  listDueDeliveries(now: Date, limit: number) {
    return this.many<HandoffDelivery>(
      DELIVERY,
      `SELECT * FROM dispatch_result_webhook_deliveries WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY next_attempt_at LIMIT ?`,
      now.toISOString(),
      limit,
    );
  }
  insertDelivery(delivery: HandoffDelivery) {
    this.prepare(insertSql('dispatch_result_webhook_deliveries', DELIVERY)).run(
      toRow(DELIVERY, delivery),
    );
  }
  updateDelivery(delivery: HandoffDelivery) {
    this.prepare(updateSql('dispatch_result_webhook_deliveries', DELIVERY, ['id'])).run(
      toRow(DELIVERY, delivery),
    );
  }
  deletePendingDeliveries(agentConnectionId: string) {
    this.changes(
      `DELETE FROM dispatch_result_webhook_deliveries WHERE agent_connection_id = ? AND status = 'pending'`,
      agentConnectionId,
    );
  }

  close() {
    this.db.close();
  }
}

export interface SqliteHandoffStoreOptions extends LocalHandoffStoreOptions {
  /** Database file. Default: `$UNISOUL_HANDOFF_DB`, else `~/.unisoul/handoff.db`. `:memory:` works. */
  path?: string;
  /**
   * Make the folder 0700 and the database files 0600. Default: true when the
   * file is inside `$UNISOUL_HOME` or `~/.unisoul`.
   */
  privateFiles?: boolean;
}

export class SqliteHandoffStore extends LocalHandoffStore {
  readonly path: string;

  constructor(options: SqliteHandoffStoreOptions = {}) {
    const path = options.path ?? defaultHandoffDbPath();
    super(
      new SqliteHandoffBackend(
        path,
        options.privateFiles === undefined ? {} : { privateFiles: options.privateFiles },
      ),
      options,
    );
    this.path = path;
  }
}
