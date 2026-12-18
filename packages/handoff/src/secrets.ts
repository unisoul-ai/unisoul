/**
 * Where routine tokens and webhook signing secrets live. They are never
 * written to the handoff database, never logged and never returned by a tool.
 *
 * `FileSecretStore` keeps one file per secret in a folder that only the owner
 * can open (0700), with each file readable only by the owner (0600).
 */
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { defaultSecretsDir } from './paths.js';
import type { HandoffDelivery } from './types.js';

export interface SecretStore {
  getTargetToken(targetId: string): Promise<string | undefined>;
  setTargetToken(targetId: string, token: string): Promise<void>;
  deleteTargetToken(targetId: string): Promise<void>;
  getWebhookSecret(agentConnectionId: string): Promise<string | undefined>;
  setWebhookSecret(agentConnectionId: string, secret: string): Promise<void>;
  deleteWebhookSecret(agentConnectionId: string): Promise<void>;
  /**
   * Optional. The signing secret for one delivery, for a store that routes
   * results per Agent profile (each profile with its own secret). Without it
   * the delivery is signed with its Agent's webhook secret.
   */
  getDeliverySecret?(delivery: HandoffDelivery): Promise<string | undefined>;
}

/** Secrets in memory, for tests. */
export class InMemorySecretStore implements SecretStore {
  private readonly values = new Map<string, string>();
  getTargetToken(targetId: string) {
    return Promise.resolve(this.values.get(`t:${targetId}`));
  }
  setTargetToken(targetId: string, token: string) {
    this.values.set(`t:${targetId}`, token);
    return Promise.resolve();
  }
  deleteTargetToken(targetId: string) {
    this.values.delete(`t:${targetId}`);
    return Promise.resolve();
  }
  getWebhookSecret(agentConnectionId: string) {
    return Promise.resolve(this.values.get(`w:${agentConnectionId}`));
  }
  setWebhookSecret(agentConnectionId: string, secret: string) {
    this.values.set(`w:${agentConnectionId}`, secret);
    return Promise.resolve();
  }
  deleteWebhookSecret(agentConnectionId: string) {
    this.values.delete(`w:${agentConnectionId}`);
    return Promise.resolve();
  }
}

function restrict(path: string, mode: number): void {
  try {
    chmodSync(path, mode);
  } catch {
    // Windows and some file systems do not support POSIX modes.
  }
}

/** File names never contain the secret, and Agent names are hashed so any name is safe. */
function fileName(kind: 'target' | 'webhook', id: string): string {
  const safe = createHash('sha256').update(id).digest('hex').slice(0, 32);
  return `${kind}-${safe}.secret`;
}

export class FileSecretStore implements SecretStore {
  readonly dir: string;

  /** `dir` defaults to `~/.unisoul/handoff-secrets` (or inside `$UNISOUL_HOME`). */
  constructor(options: { dir?: string } = {}) {
    this.dir = options.dir ?? defaultSecretsDir();
  }

  private ensureDir(): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    restrict(this.dir, 0o700);
  }

  private read(name: string): Promise<string | undefined> {
    const path = join(this.dir, name);
    if (!existsSync(path)) return Promise.resolve(undefined);
    restrict(path, 0o600);
    const value = readFileSync(path, 'utf8').trim();
    return Promise.resolve(value || undefined);
  }

  private write(name: string, value: string): Promise<void> {
    if (!value || /[\r\n]/.test(value)) {
      return Promise.reject(new Error('A secret must be one non-empty line.'));
    }
    this.ensureDir();
    const path = join(this.dir, name);
    const temp = `${path}.${process.pid}.tmp`;
    // Created owner-only, so the secret is never briefly readable by others.
    writeFileSync(temp, `${value}\n`, { mode: 0o600, flag: 'w' });
    restrict(temp, 0o600);
    renameSync(temp, path);
    restrict(path, 0o600);
    return Promise.resolve();
  }

  private remove(name: string): Promise<void> {
    rmSync(join(this.dir, name), { force: true });
    return Promise.resolve();
  }

  getTargetToken(targetId: string) {
    return this.read(fileName('target', targetId));
  }
  setTargetToken(targetId: string, token: string) {
    return this.write(fileName('target', targetId), token);
  }
  deleteTargetToken(targetId: string) {
    return this.remove(fileName('target', targetId));
  }
  getWebhookSecret(agentConnectionId: string) {
    return this.read(fileName('webhook', agentConnectionId));
  }
  setWebhookSecret(agentConnectionId: string, secret: string) {
    return this.write(fileName('webhook', agentConnectionId), secret);
  }
  deleteWebhookSecret(agentConnectionId: string) {
    return this.remove(fileName('webhook', agentConnectionId));
  }
}

const SECRET_PATTERNS = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /\bwhsec_[A-Za-z0-9_-]+/g,
  /\bsk-ant-[A-Za-z0-9_-]+/g,
];

/** Removes the given secrets, and anything shaped like a bearer token or signing secret. */
export function redactSecrets(text: string, secrets: readonly (string | undefined)[] = []): string {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 4) out = out.split(secret).join('[redacted]');
  }
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, '[redacted]');
  return out;
}
