/**
 * The MemoryStore interface every memory store implements, and the local
 * stores built on the shared engine.
 */
import type { MemoryBackend } from './backend.js';
import { MemoryEngine, type MemoryEngineOptions } from './engine.js';
import { MemoryBlobStore } from './blob-store.js';
import type {
  FileAddInput,
  FileAddResult,
  FileCitationResult,
  FileCitations,
  FileCitationsOptions,
  FileCiteInput,
  FileCiteResult,
  FileContent,
  FileLinkInput,
  FileListOptions,
  FileListResult,
  FileStore,
  FileText,
  FileTextOptions,
  RecordFile,
  WorkspaceFile,
} from './files.js';
import { InMemoryBackend } from './in-memory.js';
import {
  LOCAL_WORKSPACE_ID,
  type CommitChangeInput,
  type CommitResult,
  type MemoryActor,
  type MemoryAssigneeOption,
  type MemoryBacklinks,
  type MemoryBacklinksOptions,
  type MemoryBatchInput,
  type MemoryBatchResult,
  type MemoryBoard,
  type MemoryBoardInput,
  type MemoryGraph,
  type MemoryGraphOptions,
  type MemoryHistoryOptions,
  type MemoryHubAddInput,
  type MemoryHubAddResult,
  type MemoryHubEntry,
  type MemoryHubIndex,
  type MemoryHubIndexOptions,
  type MemoryHubListOptions,
  type MemoryHubRemoveInput,
  type MemoryHubRemoveResult,
  type MemoryLintOptions,
  type MemoryLintReport,
  type MemoryParentProject,
  type MemoryPath,
  type MemoryPathOptions,
  type MemoryRecordWithLinks,
  type MemoryRevision,
  type MemoryScope,
  type MemorySearchOptions,
  type MemorySearchResult,
  type MemorySprint,
  type MemorySprintArchiveResult,
  type MemorySprintAssignResult,
  type MemorySprintCompleteInput,
  type MemorySprintCompleteResult,
  type MemorySprintCompletionPreview,
  type MemorySprintCreateInput,
  type MemorySprintDetail,
  type MemorySprintListScope,
  type MemorySprintMergeInput,
  type MemorySprintMergeResult,
  type MemorySprintPatch,
  type MemorySprintWithCounts,
  type MemorySummary,
  type MemorySummaryOptions,
  type MemoryWriteContext,
} from './types.js';
import { normalizeActor, normalizeMemoryId, type NormalizedActor } from './validate.js';

/** A sprint by id, or by slug: a project's sprint with projectId, else a workspace sprint. */
export type MemorySprintRefInput =
  { sprintId: string } | { projectId?: string | null; slug: string };

/** Options for listing sprints. */
export interface MemorySprintListOptions {
  includeArchived?: boolean;
  /** Without a project: `workspace` (default) lists workspace sprints, `all` every sprint. */
  scope?: MemorySprintListScope;
  /** planned, active, completed, or the label aliases current, next, future, done. */
  status?: string;
}

/** Scope plus who is asking, for reads that depend on the caller (assigned_to_me). */
export interface MemoryReadContext extends MemoryScope {
  actor?: MemoryActor;
}

export interface MemorySprintUpdateInput {
  sprintId: string;
  expectedRevision: number;
  reason: string;
  patch: MemorySprintPatch;
}

export interface MemorySprintAssignInput {
  taskIds: string[];
  sprintId?: string | null;
  backlog?: boolean;
  /** Optional; the stored reason defaults to `sprint_assign`. */
  reason?: string;
}

/**
 * Agent memory: projects, tasks, notes and decisions with revisions, links and
 * sprints, and the Files they cite (`FileStore`). Every write goes through `commitChange` or a sprint method and is
 * all-or-nothing. Nothing is ever deleted; records are archived and links are
 * soft-removed.
 *
 * Every method takes an optional workspace scope. Local stores have one
 * implicit workspace, so callers leave it out; a hosted store passes the
 * workspace of the Agent on every call. Records, links and sprints in another
 * workspace read exactly like missing ids (`not_found`).
 *
 * Errors the caller can act on are `MemoryError`s with a stable `code`.
 */
export interface MemoryStore extends FileStore {
  commitChange(input: CommitChangeInput): Promise<CommitResult>;
  /** The record plus its active links, labelled for the reader. Archived records are returned. */
  getRecord(id: string, scope?: MemoryScope): Promise<MemoryRecordWithLinks>;
  /**
   * Text search (ranked) or a filtered list (newest first, or by order inside a
   * project). `assignedToMe` uses the context's actor.
   */
  search(options?: MemorySearchOptions, scope?: MemoryReadContext): Promise<MemorySearchResult>;
  /** Revisions newest first. */
  getHistory(
    id: string,
    options?: MemoryHistoryOptions,
    scope?: MemoryScope,
  ): Promise<MemoryRevision[]>;
  /** The active `contains` parent of each id. Ids without a parent are absent. */
  getParentProjects(
    ids: readonly string[],
    scope?: MemoryScope,
  ): Promise<Map<string, MemoryParentProject>>;
  /** Counts by type and status, plus projects with their task counts. */
  getSummary(options?: MemorySummaryOptions, scope?: MemoryScope): Promise<MemorySummary>;

  /** A project's sprints, or without a project workspace sprints (scope `all`: every sprint). */
  listSprints(
    projectId: string | null | undefined,
    options?: MemorySprintListOptions,
    scope?: MemoryScope,
  ): Promise<MemorySprintWithCounts[]>;
  getSprint(ref: MemorySprintRefInput, scope?: MemoryScope): Promise<MemorySprintDetail>;
  /** A sprint's tasks grouped by status, each with its project. */
  getBoard(input: MemoryBoardInput, scope?: MemoryScope): Promise<MemoryBoard>;
  /** People and Agents tasks can be assigned to. */
  listAssignees(scope?: MemoryScope): Promise<MemoryAssigneeOption[]>;
  previewSprintCompletion(
    sprintId: string,
    scope?: MemoryScope,
  ): Promise<MemorySprintCompletionPreview>;
  createSprint(input: MemorySprintCreateInput, context?: MemoryWriteContext): Promise<MemorySprint>;
  updateSprint(input: MemorySprintUpdateInput, context?: MemoryWriteContext): Promise<MemorySprint>;
  startSprint(
    input: { sprintId: string; reason?: string },
    context?: MemoryWriteContext,
  ): Promise<MemorySprint>;
  assignSprint(
    input: MemorySprintAssignInput,
    context?: MemoryWriteContext,
  ): Promise<MemorySprintAssignResult>;
  completeSprint(
    input: MemorySprintCompleteInput,
    context?: MemoryWriteContext,
  ): Promise<MemorySprintCompleteResult>;
  archiveSprint(
    input: { sprintId: string; reason: string },
    context?: MemoryWriteContext,
  ): Promise<MemorySprintArchiveResult>;
  /** Fold source sprints into a target sprint. */
  mergeSprints(
    input: MemorySprintMergeInput,
    context?: MemoryWriteContext,
  ): Promise<MemorySprintMergeResult>;
  /** Up to 100 writes, atomic by default, with `@client_ref` ids between them. */
  commitBatch(input: MemoryBatchInput, context?: MemoryWriteContext): Promise<MemoryBatchResult>;

  /**
   * The workspace's Knowledge Hubs with their records, by display order then
   * time added. Hubs whose record is archived are hidden unless asked for.
   */
  listHubs(options?: MemoryHubListOptions, scope?: MemoryScope): Promise<MemoryHubEntry[]>;
  /**
   * The Knowledge pages linked to a hub, grouped by type and by topic (tag),
   * with link counts and totals. Fails for a record that is not a hub.
   */
  getHubIndex(
    id: string,
    options?: MemoryHubIndexOptions,
    scope?: MemoryScope,
  ): Promise<MemoryHubIndex>;
  /** Add a record as a Knowledge Hub, or change the slug or order of an existing hub. */
  addHub(input: MemoryHubAddInput, context?: MemoryWriteContext): Promise<MemoryHubAddResult>;
  /** Stop a record being a Knowledge Hub. The record is untouched. */
  removeHub(
    input: MemoryHubRemoveInput,
    context?: MemoryWriteContext,
  ): Promise<MemoryHubRemoveResult>;

  /** The record's incoming links, grouped by type. `mentions` carry the line they are on. */
  getBacklinks(
    id: string,
    options?: MemoryBacklinksOptions,
    scope?: MemoryScope,
  ): Promise<MemoryBacklinks>;
  /** The records within 1 to 3 links of a record, and the links between them. */
  getGraph(id: string, options?: MemoryGraphOptions, scope?: MemoryScope): Promise<MemoryGraph>;
  /** A shortest path of up to 4 links between two records. */
  getPath(
    fromId: string,
    toId: string,
    options?: MemoryPathOptions,
    scope?: MemoryScope,
  ): Promise<MemoryPath>;
  /** Broken wikilinks, orphan, empty and stale pages, and superseded decisions still in use. */
  lint(options?: MemoryLintOptions, scope?: MemoryScope): Promise<MemoryLintReport>;

  /** Release the store. Further calls fail. */
  close(): Promise<void>;
}

export interface LocalMemoryStoreOptions extends MemoryEngineOptions {
  /** The actor for writes that pass none. Defaults to `{ name: 'Agent' }`. */
  defaultActor?: MemoryActor;
  /** The workspace for calls that pass none. Defaults to LOCAL_WORKSPACE_ID. */
  workspaceId?: string;
}

export const DEFAULT_MEMORY_ACTOR: MemoryActor = { name: 'Agent' };

/**
 * A MemoryStore on the shared engine and any MemoryBackend. On a `serial`
 * backend (SQLite, in-memory) the engine runs operations one at a time in call
 * order, so two calls in one process never interleave. On a `concurrent`
 * backend they overlap and the backend isolates each write. `close()` waits for
 * every operation already started.
 */
export class LocalMemoryStore implements MemoryStore {
  protected readonly engine: MemoryEngine;
  private readonly defaultWorkspace: string;
  private readonly defaultActor: MemoryActor;
  private closed = false;

  constructor(backend: MemoryBackend, options: LocalMemoryStoreOptions = {}) {
    this.engine = new MemoryEngine(backend, options);
    this.defaultWorkspace = normalizeMemoryId(
      options.workspaceId ?? LOCAL_WORKSPACE_ID,
      'workspaceId',
    );
    this.defaultActor = options.defaultActor ?? DEFAULT_MEMORY_ACTOR;
    normalizeActor(this.defaultActor);
  }

  private ws(scope: MemoryScope | undefined): string {
    return scope?.workspaceId === undefined
      ? this.defaultWorkspace
      : normalizeMemoryId(scope.workspaceId, 'workspaceId');
  }

  private actor(actor: MemoryActor | undefined): NormalizedActor {
    return normalizeActor(actor ?? this.defaultActor);
  }

  private run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.closed) {
      return Promise.reject(new Error('This memory store is closed.'));
    }
    // The engine queues the operation on a serial backend.
    return (async () => fn())();
  }

  commitChange(input: CommitChangeInput): Promise<CommitResult> {
    return this.run(() => {
      const workspaceId = this.ws({ workspaceId: input?.workspaceId });
      return this.engine.commitChange(workspaceId, this.actor(input?.actor), input);
    });
  }

  getRecord(id: string, scope?: MemoryScope): Promise<MemoryRecordWithLinks> {
    return this.run(() => this.engine.getRecord(this.ws(scope), id));
  }

  search(options?: MemorySearchOptions, scope?: MemoryReadContext): Promise<MemorySearchResult> {
    return this.run(() => this.engine.search(this.ws(scope), options, this.actor(scope?.actor)));
  }

  getHistory(
    id: string,
    options?: MemoryHistoryOptions,
    scope?: MemoryScope,
  ): Promise<MemoryRevision[]> {
    return this.run(() => this.engine.getHistory(this.ws(scope), id, options));
  }

  getParentProjects(
    ids: readonly string[],
    scope?: MemoryScope,
  ): Promise<Map<string, MemoryParentProject>> {
    return this.run(() => this.engine.getParentProjects(this.ws(scope), ids));
  }

  getSummary(options?: MemorySummaryOptions, scope?: MemoryScope): Promise<MemorySummary> {
    return this.run(() => this.engine.getSummary(this.ws(scope), options));
  }

  listSprints(
    projectId: string | null | undefined,
    options?: MemorySprintListOptions,
    scope?: MemoryScope,
  ): Promise<MemorySprintWithCounts[]> {
    return this.run(() => this.engine.listSprints(this.ws(scope), projectId, options));
  }

  getBoard(input: MemoryBoardInput, scope?: MemoryScope): Promise<MemoryBoard> {
    return this.run(() => this.engine.board(this.ws(scope), input ?? {}));
  }

  listAssignees(scope?: MemoryScope): Promise<MemoryAssigneeOption[]> {
    return this.run(() => this.engine.listAssignees(this.ws(scope)));
  }

  mergeSprints(
    input: MemorySprintMergeInput,
    context?: MemoryWriteContext,
  ): Promise<MemorySprintMergeResult> {
    return this.run(() =>
      this.engine.mergeSprints(this.ws(context), this.actor(context?.actor), input),
    );
  }

  commitBatch(input: MemoryBatchInput, context?: MemoryWriteContext): Promise<MemoryBatchResult> {
    return this.run(() =>
      this.engine.commitBatch(this.ws(context), this.actor(context?.actor), input),
    );
  }

  listHubs(options?: MemoryHubListOptions, scope?: MemoryScope): Promise<MemoryHubEntry[]> {
    return this.run(() => this.engine.listHubs(this.ws(scope), options));
  }

  getHubIndex(
    id: string,
    options?: MemoryHubIndexOptions,
    scope?: MemoryScope,
  ): Promise<MemoryHubIndex> {
    return this.run(() => this.engine.getHubIndex(this.ws(scope), id, options));
  }

  addHub(input: MemoryHubAddInput, context?: MemoryWriteContext): Promise<MemoryHubAddResult> {
    return this.run(() => this.engine.addHub(this.ws(context), this.actor(context?.actor), input));
  }

  removeHub(
    input: MemoryHubRemoveInput,
    context?: MemoryWriteContext,
  ): Promise<MemoryHubRemoveResult> {
    return this.run(() =>
      this.engine.removeHub(this.ws(context), this.actor(context?.actor), input),
    );
  }

  getBacklinks(
    id: string,
    options?: MemoryBacklinksOptions,
    scope?: MemoryScope,
  ): Promise<MemoryBacklinks> {
    return this.run(() => this.engine.getBacklinks(this.ws(scope), id, options));
  }

  getGraph(id: string, options?: MemoryGraphOptions, scope?: MemoryScope): Promise<MemoryGraph> {
    return this.run(() => this.engine.getGraph(this.ws(scope), id, options));
  }

  getPath(
    fromId: string,
    toId: string,
    options?: MemoryPathOptions,
    scope?: MemoryScope,
  ): Promise<MemoryPath> {
    return this.run(() => this.engine.getPath(this.ws(scope), fromId, toId, options));
  }

  lint(options?: MemoryLintOptions, scope?: MemoryScope): Promise<MemoryLintReport> {
    return this.run(() => this.engine.lint(this.ws(scope), options));
  }

  getSprint(ref: MemorySprintRefInput, scope?: MemoryScope): Promise<MemorySprintDetail> {
    return this.run(() => this.engine.getSprint(this.ws(scope), ref));
  }

  previewSprintCompletion(
    sprintId: string,
    scope?: MemoryScope,
  ): Promise<MemorySprintCompletionPreview> {
    return this.run(() => this.engine.previewSprintCompletion(this.ws(scope), sprintId));
  }

  createSprint(
    input: MemorySprintCreateInput,
    context?: MemoryWriteContext,
  ): Promise<MemorySprint> {
    return this.run(() =>
      this.engine.createSprint(this.ws(context), this.actor(context?.actor), input),
    );
  }

  updateSprint(
    input: MemorySprintUpdateInput,
    context?: MemoryWriteContext,
  ): Promise<MemorySprint> {
    return this.run(() =>
      this.engine.updateSprint(
        this.ws(context),
        this.actor(context?.actor),
        input?.sprintId,
        input?.expectedRevision,
        input?.reason,
        input?.patch,
      ),
    );
  }

  startSprint(
    input: { sprintId: string; reason?: string },
    context?: MemoryWriteContext,
  ): Promise<MemorySprint> {
    return this.run(() =>
      this.engine.startSprint(
        this.ws(context),
        this.actor(context?.actor),
        input?.sprintId,
        input?.reason,
      ),
    );
  }

  assignSprint(
    input: MemorySprintAssignInput,
    context?: MemoryWriteContext,
  ): Promise<MemorySprintAssignResult> {
    return this.run(() =>
      this.engine.assignSprint(this.ws(context), this.actor(context?.actor), input),
    );
  }

  completeSprint(
    input: MemorySprintCompleteInput,
    context?: MemoryWriteContext,
  ): Promise<MemorySprintCompleteResult> {
    return this.run(() =>
      this.engine.completeSprint(this.ws(context), this.actor(context?.actor), input),
    );
  }

  archiveSprint(
    input: { sprintId: string; reason: string },
    context?: MemoryWriteContext,
  ): Promise<MemorySprintArchiveResult> {
    return this.run(() =>
      this.engine.archiveSprint(
        this.ws(context),
        this.actor(context?.actor),
        input?.sprintId,
        input?.reason,
      ),
    );
  }

  addFile(input: FileAddInput, context?: MemoryWriteContext): Promise<FileAddResult> {
    return this.run(() => this.engine.addFile(this.ws(context), this.actor(context?.actor), input));
  }

  linkFile(input: FileLinkInput, context?: MemoryWriteContext): Promise<FileAddResult> {
    return this.run(() =>
      this.engine.linkFile(this.ws(context), this.actor(context?.actor), input),
    );
  }

  getFile(id: string, scope?: MemoryScope): Promise<WorkspaceFile> {
    return this.run(() => this.engine.getFile(this.ws(scope), id));
  }

  getFileContent(id: string, scope?: MemoryScope): Promise<FileContent> {
    return this.run(() => this.engine.getFileContent(this.ws(scope), id));
  }

  getFileLocalPath(id: string, scope?: MemoryScope): Promise<string | null> {
    return this.run(() => this.engine.getFileLocalPath(this.ws(scope), id));
  }

  getFileText(id: string, options?: FileTextOptions, scope?: MemoryScope): Promise<FileText> {
    return this.run(() => this.engine.getFileText(this.ws(scope), id, options));
  }

  listFiles(options?: FileListOptions, scope?: MemoryScope): Promise<FileListResult> {
    return this.run(() => this.engine.listFiles(this.ws(scope), options));
  }

  archiveFile(
    input: { fileId: string; reason: string },
    context?: MemoryWriteContext,
  ): Promise<WorkspaceFile> {
    return this.run(() =>
      this.engine.archiveFile(this.ws(context), this.actor(context?.actor), input),
    );
  }

  unarchiveFile(input: { fileId: string }, context?: MemoryWriteContext): Promise<WorkspaceFile> {
    return this.run(() =>
      this.engine.unarchiveFile(this.ws(context), this.actor(context?.actor), input),
    );
  }

  citeFile(input: FileCiteInput, context?: MemoryWriteContext): Promise<FileCiteResult> {
    return this.run(() =>
      this.engine.citeFile(this.ws(context), this.actor(context?.actor), input),
    );
  }

  unciteFile(
    input: { recordId: string; fileId: string; reason: string },
    context?: MemoryWriteContext,
  ): Promise<FileCitationResult> {
    return this.run(() =>
      this.engine.unciteFile(this.ws(context), this.actor(context?.actor), input),
    );
  }

  listFileCitations(
    fileId: string,
    options?: FileCitationsOptions,
    scope?: MemoryScope,
  ): Promise<FileCitations> {
    return this.run(() => this.engine.listFileCitations(this.ws(scope), fileId, options));
  }

  listRecordFiles(recordId: string, scope?: MemoryScope): Promise<RecordFile[]> {
    return this.run(() => this.engine.listRecordFiles(this.ws(scope), recordId));
  }

  async close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      await this.engine.settled();
      await this.engine.backend.close?.();
    }
  }
}

/** A MemoryStore that lives in process memory. For tests and short-lived embeds. */
export class InMemoryMemoryStore extends LocalMemoryStore {
  constructor(options: LocalMemoryStoreOptions = {}) {
    super(new InMemoryBackend(), { ...options, blobs: options.blobs ?? new MemoryBlobStore() });
  }
}
