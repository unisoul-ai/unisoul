/**
 * The two spaces a record can be in: Knowledge (what the workspace knows) and
 * Project (work, and the notes that belong to it). A space is derived on read
 * from what is already stored, so no record is moved or rewritten.
 */
import {
  MEMORY_SPACES,
  MemoryError,
  type MemoryFields,
  type MemoryRecordType,
  type MemorySpace,
} from './types.js';

/** The `space` argument of search and the summary. Undefined means every record. */
export function normalizeSpaceFilter(value: unknown): MemorySpace | undefined {
  if (value === undefined) return undefined;
  if (!isMemorySpace(value)) {
    throw new MemoryError(
      'validation_failed',
      `space must be one of: ${MEMORY_SPACES.join(', ')}.`,
      { field: 'space' },
    );
  }
  return value;
}

export function isMemorySpace(value: unknown): value is MemorySpace {
  return (MEMORY_SPACES as readonly unknown[]).includes(value);
}

/** What `deriveMemorySpace` needs to know besides the record itself. */
export interface MemorySpaceContext {
  /** The record is registered as a Knowledge Hub. */
  isCompanyHub: boolean;
  /** An active `contains` link puts the record in a project. */
  inProject: boolean;
}

/**
 * The space of a record. The first rule that applies wins:
 *
 * 1. An explicit marker, `fields.space` (every type but projects and tasks).
 * 2. A Knowledge Hub is knowledge, whatever its type and wherever it sits.
 * 3. Projects and tasks are project, also when a hub links to them.
 * 4. A note or decision contained in a project is project, also when a hub
 *    links to it.
 * 5. Every other note or decision is knowledge, linked to a hub or not.
 * 6. People, concepts and sources are knowledge wherever they sit.
 *
 * So a hub link alone never changes the answer: a note it could make knowledge
 * already is (rule 5), and containment outranks it (rule 4).
 */
export function deriveMemorySpace(
  record: { type: MemoryRecordType; fields: MemoryFields },
  context: MemorySpaceContext,
): MemorySpace {
  if (record.type === 'project' || record.type === 'task') {
    return context.isCompanyHub ? 'knowledge' : 'project';
  }
  if (isMemorySpace(record.fields.space)) return record.fields.space;
  if (context.isCompanyHub) return 'knowledge';
  const followsProject = record.type === 'note' || record.type === 'decision';
  return followsProject && context.inProject ? 'project' : 'knowledge';
}
