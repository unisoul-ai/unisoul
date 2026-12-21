import {
  SPRINT_VIEW_EMPTY_REASONS,
  SPRINT_VIEW_PRIORITIES,
  SPRINT_VIEW_SPRINT_LABELS,
  SPRINT_VIEW_SPRINT_STATUSES,
  SPRINT_VIEW_STATUSES,
} from './contract.js';

const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: 'null' }] });
const string = { type: 'string' };
const count = { type: 'integer', minimum: 0 };

/**
 * JSON Schema (draft 2020-12) for SprintView v1. The same document as
 * `schema/sprint-view.v1.json`; a test keeps the two identical.
 */
export const SPRINT_VIEW_V1_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/unisoul-ai/unisoul/blob/main/packages/views/schema/sprint-view.v1.json',
  title: 'SprintView v1',
  description:
    'A read-only sprint board: one sprint, its tasks grouped into the six board statuses, and counts for the whole sprint.',
  type: 'object',
  additionalProperties: false,
  required: [
    'schemaVersion',
    'asOf',
    'sprint',
    'project',
    'columns',
    'totals',
    'truncated',
    'limit',
    'emptyReason',
  ],
  properties: {
    schemaVersion: { const: 1 },
    asOf: { type: 'string', format: 'date-time' },
    sprint: nullable({ $ref: '#/$defs/sprint' }),
    project: nullable({ $ref: '#/$defs/project' }),
    columns: {
      type: 'array',
      minItems: SPRINT_VIEW_STATUSES.length,
      maxItems: SPRINT_VIEW_STATUSES.length,
      items: { $ref: '#/$defs/column' },
    },
    totals: { $ref: '#/$defs/totals' },
    truncated: { type: 'boolean' },
    limit: nullable(count),
    emptyReason: nullable({ enum: [...SPRINT_VIEW_EMPTY_REASONS] }),
  },
  $defs: {
    status: { enum: [...SPRINT_VIEW_STATUSES] },
    sprint: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'name', 'label', 'status', 'startsOn', 'endsOn', 'goal'],
      properties: {
        id: string,
        name: string,
        label: { enum: [...SPRINT_VIEW_SPRINT_LABELS] },
        status: { enum: [...SPRINT_VIEW_SPRINT_STATUSES] },
        startsOn: nullable(string),
        endsOn: nullable(string),
        goal: nullable(string),
      },
    },
    project: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'ref', 'title'],
      properties: { id: string, ref: nullable(string), title: string },
    },
    column: {
      type: 'object',
      additionalProperties: false,
      required: ['status', 'label', 'count', 'tasks'],
      properties: {
        status: { $ref: '#/$defs/status' },
        label: string,
        count,
        tasks: { type: 'array', items: { $ref: '#/$defs/task' } },
      },
    },
    task: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'ref', 'title', 'status', 'priority', 'assignee', 'area', 'project', 'url'],
      properties: {
        id: string,
        ref: nullable(string),
        title: string,
        status: { $ref: '#/$defs/status' },
        priority: nullable({ enum: [...SPRINT_VIEW_PRIORITIES] }),
        assignee: nullable({
          type: 'object',
          additionalProperties: false,
          required: ['name'],
          properties: { name: string },
        }),
        area: nullable(string),
        project: nullable({
          type: 'object',
          additionalProperties: false,
          required: ['ref', 'title'],
          properties: { ref: nullable(string), title: string },
        }),
        url: nullable(string),
      },
    },
    totals: {
      type: 'object',
      additionalProperties: false,
      required: ['all', 'byStatus'],
      properties: {
        all: count,
        byStatus: {
          type: 'object',
          additionalProperties: false,
          required: [...SPRINT_VIEW_STATUSES],
          properties: Object.fromEntries(SPRINT_VIEW_STATUSES.map((status) => [status, count])),
        },
      },
    },
  },
} as const;
