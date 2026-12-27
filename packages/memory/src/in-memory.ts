/** A memory backend that keeps everything in process. For tests and short-lived embeds. */
import {
  compareHubs,
  compareSprints,
  linkMatches,
  recordMatches,
  type LinkQuery,
  type MemoryBackend,
  type RecordQuery,
  type SprintQuery,
} from './backend.js';
import {
  compareFiles,
  fileCitationMatches,
  fileMatches,
  type FileCitation,
  type FileCitationQuery,
  type FileFind,
  type WorkspaceFile,
  type WorkspaceFileArchive,
} from './files.js';
import { externalFileUrlKey } from './file-hosting.js';
import { parseSearchQuery, scoreText } from './search-query.js';
import type { MemoryHub, MemoryLink, MemoryRecord, MemoryRevision, MemorySprint } from './types.js';

interface State {
  records: Map<string, MemoryRecord & { workspaceId: string }>;
  revisions: Array<MemoryRevision & { workspaceId: string }>;
  links: Map<string, MemoryLink>;
  sprints: Map<string, MemorySprint>;
  /** Knowledge Hubs by `<workspace id>:<record id>`. */
  hubs: Map<string, MemoryHub>;
  files: Map<string, WorkspaceFile>;
  citations: Map<string, FileCitation>;
  /** Next record number per workspace. */
  counters: Map<string, number>;
}

function emptyState(): State {
  return {
    records: new Map(),
    revisions: [],
    links: new Map(),
    sprints: new Map(),
    hubs: new Map(),
    files: new Map(),
    citations: new Map(),
    counters: new Map(),
  };
}

function cloneState(state: State): State {
  return structuredClone(state);
}

/** Copies on the way in and out so callers can never mutate stored rows. */
const copy = <T>(value: T): T => structuredClone(value);

export class InMemoryBackend implements MemoryBackend {
  private state: State = emptyState();
  private depth = 0;

  async transaction<T>(_workspaceId: string, fn: (tx: MemoryBackend) => Promise<T>): Promise<T> {
    if (this.depth > 0) {
      return fn(this);
    }
    const saved = cloneState(this.state);
    this.depth += 1;
    try {
      return await fn(this);
    } catch (error) {
      this.state = saved;
      throw error;
    } finally {
      this.depth -= 1;
    }
  }

  getRecord(workspaceId: string, id: string): MemoryRecord | null {
    const found = this.state.records.get(id);
    return found && found.workspaceId === workspaceId ? copy(found) : null;
  }

  getRecordByNumber(workspaceId: string, number: number): MemoryRecord | null {
    for (const record of this.state.records.values()) {
      if (record.workspaceId === workspaceId && record.number === number) return copy(record);
    }
    return null;
  }

  allocateRecordNumber(workspaceId: string): number {
    const next = this.state.counters.get(workspaceId) ?? 1;
    this.state.counters.set(workspaceId, next + 1);
    return next;
  }

  insertRecord(record: MemoryRecord): void {
    if (this.state.records.has(record.id)) {
      throw new Error(`duplicate memory record id ${record.id}`);
    }
    for (const other of this.state.records.values()) {
      if (other.workspaceId !== record.workspaceId) continue;
      if (record.number != null && other.number === record.number) {
        throw new Error(`duplicate memory record number ${record.number}`);
      }
      if (
        record.type === 'project' &&
        other.type === 'project' &&
        record.key != null &&
        other.key === record.key
      ) {
        throw new Error(`duplicate project key ${record.key}`);
      }
    }
    this.state.records.set(record.id, copy(record));
  }

  updateRecord(record: MemoryRecord): void {
    this.state.records.set(record.id, copy(record));
  }

  listRecords(workspaceId: string, query: RecordQuery = {}): MemoryRecord[] {
    return [...this.state.records.values()]
      .filter((record) => record.workspaceId === workspaceId && recordMatches(record, query))
      .map(copy);
  }

  textSearch(workspaceId: string, query: string): Map<string, number> {
    const parsed = parseSearchQuery(query);
    const out = new Map<string, number>();
    for (const record of this.state.records.values()) {
      if (record.workspaceId !== workspaceId) continue;
      const score = scoreText(parsed, record.title, record.body);
      if (score !== null) out.set(record.id, score);
    }
    return out;
  }

  insertRevision(workspaceId: string, revision: MemoryRevision): void {
    const clash = this.state.revisions.some(
      (row) => row.recordId === revision.recordId && row.revision === revision.revision,
    );
    if (clash) {
      throw new Error(`duplicate revision ${revision.revision} for ${revision.recordId}`);
    }
    this.state.revisions.push({ ...copy(revision), workspaceId });
  }

  listRevisionAgents(workspaceId: string): Array<{ agentConnectionId: string; name: string }> {
    const latest = new Map<string, { name: string; at: number }>();
    for (const row of this.state.revisions) {
      if (row.workspaceId !== workspaceId || !row.agentConnectionId) continue;
      const at = row.createdAt.getTime();
      const seen = latest.get(row.agentConnectionId);
      if (!seen || at >= seen.at) latest.set(row.agentConnectionId, { name: row.actorName, at });
    }
    return [...latest].map(([agentConnectionId, { name }]) => ({ agentConnectionId, name }));
  }

  listRevisions(workspaceId: string, recordId: string): MemoryRevision[] {
    return this.state.revisions
      .filter((row) => row.workspaceId === workspaceId && row.recordId === recordId)
      .sort((left, right) => right.revision - left.revision)
      .map(({ workspaceId: _ws, ...row }) => copy(row));
  }

  insertLink(link: MemoryLink): void {
    this.state.links.set(link.id, copy(link));
  }

  updateLink(link: MemoryLink): void {
    this.state.links.set(link.id, copy(link));
  }

  listLinks(workspaceId: string, query: LinkQuery = {}): MemoryLink[] {
    return [...this.state.links.values()]
      .filter((link) => link.workspaceId === workspaceId && linkMatches(link, query))
      .sort(
        (left, right) =>
          left.createdAt.getTime() - right.createdAt.getTime() ||
          (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
      )
      .map(copy);
  }

  getSprint(workspaceId: string, id: string): MemorySprint | null {
    const found = this.state.sprints.get(id);
    return found && found.workspaceId === workspaceId ? copy(found) : null;
  }

  insertSprint(sprint: MemorySprint): void {
    this.state.sprints.set(sprint.id, copy(sprint));
  }

  updateSprint(sprint: MemorySprint): void {
    this.state.sprints.set(sprint.id, copy(sprint));
  }

  listSprints(workspaceId: string, query: SprintQuery = {}): MemorySprint[] {
    return [...this.state.sprints.values()]
      .filter(
        (sprint) =>
          sprint.workspaceId === workspaceId &&
          (query.projectId === undefined || (sprint.projectId ?? null) === query.projectId) &&
          (query.includeArchived || sprint.archivedAt === null),
      )
      .sort(compareSprints)
      .map(copy);
  }

  getHub(workspaceId: string, recordId: string): MemoryHub | null {
    const found = this.state.hubs.get(`${workspaceId}:${recordId}`);
    return found ? copy(found) : null;
  }

  upsertHub(hub: MemoryHub): void {
    const record = this.state.records.get(hub.recordId);
    if (!record || record.workspaceId !== hub.workspaceId) {
      throw new Error(`no memory record ${hub.recordId} for this hub`);
    }
    for (const other of this.state.hubs.values()) {
      if (
        other.workspaceId === hub.workspaceId &&
        other.recordId !== hub.recordId &&
        hub.slug !== null &&
        other.slug === hub.slug
      ) {
        throw new Error(`duplicate hub slug ${hub.slug}`);
      }
    }
    this.state.hubs.set(`${hub.workspaceId}:${hub.recordId}`, copy(hub));
  }

  deleteHub(workspaceId: string, recordId: string): void {
    this.state.hubs.delete(`${workspaceId}:${recordId}`);
  }

  listHubs(workspaceId: string): MemoryHub[] {
    return [...this.state.hubs.values()]
      .filter((hub) => hub.workspaceId === workspaceId)
      .sort(compareHubs)
      .map(copy);
  }

  getFile(workspaceId: string, id: string): WorkspaceFile | null {
    const found = this.state.files.get(id);
    return found?.workspaceId === workspaceId ? copy(found) : null;
  }

  getFileByHash(workspaceId: string, sha256: string): WorkspaceFile | null {
    for (const file of this.state.files.values()) {
      if (file.workspaceId === workspaceId && file.sha256 === sha256) return copy(file);
    }
    return null;
  }

  getExternalFileByUrl(workspaceId: string, normalizedSourceUrl: string): WorkspaceFile | null {
    for (const file of this.state.files.values()) {
      if (file.workspaceId === workspaceId && externalFileUrlKey(file) === normalizedSourceUrl) {
        return copy(file);
      }
    }
    return null;
  }

  insertFile(file: WorkspaceFile): void {
    const url = externalFileUrlKey(file);
    if (
      this.state.files.has(file.id) ||
      (file.sha256 !== null && this.getFileByHash(file.workspaceId, file.sha256)) ||
      (url !== null && this.getExternalFileByUrl(file.workspaceId, url))
    ) {
      throw new Error(`duplicate file ${file.id}`);
    }
    this.state.files.set(file.id, copy(file));
  }

  setFileArchive(workspaceId: string, id: string, archive: WorkspaceFileArchive): void {
    const found = this.getFile(workspaceId, id);
    if (!found) return;
    this.state.files.set(id, {
      ...found,
      archivedAt: archive.archivedAt,
      archivedByAgentConnectionId: archive.archivedByAgentConnectionId,
      archivedByName: archive.archivedByName,
      archivedByUserId: archive.archivedByUserId ?? null,
      archivedReason: archive.archivedReason,
    });
  }

  findFiles(workspaceId: string, find: FileFind): WorkspaceFile[] {
    return [...this.state.files.values()]
      .filter((file) => file.workspaceId === workspaceId && fileMatches(file, find))
      .sort(compareFiles)
      .slice(0, find.limit)
      .map(copy);
  }

  insertFileCitation(citation: FileCitation): void {
    const { workspaceId, recordId, fileId } = citation;
    if (!this.getRecord(workspaceId, recordId) || !this.getFile(workspaceId, fileId)) {
      throw new Error('a citation needs a record and a file in its workspace');
    }
    if (this.listFileCitations(workspaceId, { recordId, fileId }).length > 0) {
      throw new Error(`duplicate citation of ${fileId} by ${recordId}`);
    }
    this.state.citations.set(citation.id, copy(citation));
  }

  updateFileCitation(citation: FileCitation): void {
    this.state.citations.set(citation.id, copy(citation));
  }

  listFileCitations(workspaceId: string, query: FileCitationQuery = {}): FileCitation[] {
    return [...this.state.citations.values()]
      .filter((item) => item.workspaceId === workspaceId && fileCitationMatches(item, query))
      .sort(
        (left, right) =>
          left.createdAt.getTime() - right.createdAt.getTime() ||
          (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
      )
      .map(copy);
  }
}
