/** A memory backend that keeps everything in process. For tests and short-lived embeds. */
import {
  compareSprints,
  linkMatches,
  recordMatches,
  type LinkQuery,
  type MemoryBackend,
  type RecordQuery,
  type SprintQuery,
} from './backend.js';
import { parseSearchQuery, scoreText } from './search-query.js';
import type { MemoryLink, MemoryRecord, MemoryRevision, MemorySprint } from './types.js';

interface State {
  records: Map<string, MemoryRecord & { workspaceId: string }>;
  revisions: Array<MemoryRevision & { workspaceId: string }>;
  links: Map<string, MemoryLink>;
  sprints: Map<string, MemorySprint>;
}

function emptyState(): State {
  return { records: new Map(), revisions: [], links: new Map(), sprints: new Map() };
}

function cloneState(state: State): State {
  return structuredClone(state);
}

/** Copies on the way in and out so callers can never mutate stored rows. */
const copy = <T>(value: T): T => structuredClone(value);

export class InMemoryBackend implements MemoryBackend {
  private state: State = emptyState();
  private depth = 0;

  transaction<T>(fn: () => T): T {
    if (this.depth > 0) {
      return fn();
    }
    const saved = cloneState(this.state);
    this.depth += 1;
    try {
      return fn();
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

  insertRecord(record: MemoryRecord): void {
    if (this.state.records.has(record.id)) {
      throw new Error(`duplicate memory record id ${record.id}`);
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
          (query.projectId === undefined || sprint.projectId === query.projectId) &&
          (query.includeArchived || sprint.archivedAt === null),
      )
      .sort(compareSprints)
      .map(copy);
  }
}
