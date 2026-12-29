import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { McpToolAnnotations, McpToolDefinition } from './jsonrpc.js';
import {
  PERSONA_APP_RELATIONS,
  renderKnowledgeEntry,
  type KnowledgeEntry,
  type PersonaMission,
  type PersonaSoul,
} from '@unisoul-ai/persona-spec';
import {
  createDirectoryClient,
  createFixtureFetch,
  DirectoryRevokedError,
  FIXTURE_BASE_URL,
  type DirectoryClient,
  type FetchLike,
} from '@unisoul-ai/directory-client';
import {
  writePersonaFolder,
  type LocalPersona,
  type PersonaAppRef,
  type PersonaLibrary,
} from '@unisoul-ai/engine';
import {
  callMemoryTool,
  memoryToolContent,
  memoryToolDefinitions,
  memoryToolNames,
  type MemoryActor,
  type MemoryStore,
  type MemoryToolKind,
} from '@unisoul-ai/memory';
import {
  callHandoffTool,
  handoffToolDefinitions,
  type HandoffService,
  type HandoffToolName,
} from '@unisoul-ai/handoff';
import type { Fetcher } from '@unisoul-ai/tools';
import { Args } from './args.js';
import type { LocalMcpConfig } from './config.js';
import { coreTools } from './core-tools.js';
import { ToolError } from './errors.js';
import { buildAdoptionReceipt } from './receipt.js';
import { sprintViewTool } from './sprint-view.js';
import { TOOL_NAME_PREFIX, TOOL_NAMES, type ToolKey } from './tool-names.js';
import { ToolOutput } from './tool-output.js';

export const SERVER_USER_AGENT = 'unisoul-mcp-local/0.0.0';

export interface ToolContext {
  library: PersonaLibrary;
  config: LocalMcpConfig;
  /** Overrides the network fetch for a live directory. Ignored in fixture mode. */
  fetch?: FetchLike;
  /** Overrides how local `tools_run` tools read pages. */
  toolFetcher?: Fetcher;
  /** The memory store, opened on first use. */
  memory: () => MemoryStore;
  /** Who memory writes are recorded as: the host from `initialize`, else "Agent". */
  memoryActor: () => MemoryActor;
  /** The handoff service, opened on first use (with its local runner). */
  handoff: () => HandoffService;
  /** This server's Agent name for handoff grants and runner checks. */
  handoffAgent: () => string;
}

export interface LocalTool {
  key: ToolKey;
  definition: McpToolDefinition;
  /** Returns a payload sent as JSON text, or a `ToolOutput` with its own text and data. */
  run(args: Args, context: ToolContext): Promise<unknown>;
}

const KNOWLEDGE_STATUSES = [
  'untested',
  'testing',
  'supported',
  'mixed',
  'refuted',
  'superseded',
] as const;
const KNOWLEDGE_CONFIDENCE = ['low', 'medium', 'high'] as const;
const EVIDENCE_KINDS = [
  'external',
  'experiment',
  'observation',
  'expert_judgement',
  'imported',
] as const;
const EVIDENCE_OUTCOMES = ['supports', 'contradicts', 'mixed', 'inconclusive'] as const;
const WRITE_ACTIONS = ['create', 'refine', 'record_evidence'] as const;

const personaProp = {
  type: 'string',
  description: `Local persona slug, from ${TOOL_NAMES.listPersonas}.`,
};
const slugListProp = { type: 'array', items: { type: 'string' } };
const missionProp = {
  description:
    'The goal as one sentence, or an object: { goal, context?, audience?, success_criteria?, constraints? }.',
  anyOf: [{ type: 'string' }, { type: 'object' }],
};
const soulProp = {
  description:
    'How the persona behaves: plain instructions, or a Persona Spec soul object. Skills hold the steps; the soul holds judgment.',
  anyOf: [{ type: 'string' }, { type: 'object' }],
};
const appsProp = {
  type: 'array',
  description: 'Apps the persona names. requires: cannot work without it. works_with: optional.',
  items: {
    type: 'object',
    properties: {
      slug: { type: 'string' },
      relation: { type: 'string', enum: [...PERSONA_APP_RELATIONS] },
      note: { type: 'string' },
    },
    required: ['slug', 'relation'],
    additionalProperties: false,
  },
};

function schema(
  properties: Record<string, unknown>,
  required: string[] = [],
): Record<string, unknown> {
  return { type: 'object', properties, required, additionalProperties: false };
}

const READ: McpToolAnnotations = { readOnlyHint: true, openWorldHint: false };
const WRITE: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
};
const DIRECTORY_READ: McpToolAnnotations = { readOnlyHint: true, openWorldHint: true };

function directory(context: ToolContext): { client: DirectoryClient; source: string } {
  const settings = context.config.directory;
  if (settings.mode === 'none') {
    throw new ToolError(
      'directory_not_configured',
      'No directory is configured, so directory tools are off and no network call was made. ' +
        'Set UNISOUL_DIRECTORY_URL to a live directory origin, or UNISOUL_DIRECTORY_FIXTURES=1 to use the bundled fixtures, then restart the server. Local persona and knowledge tools work without it.',
    );
  }
  if (settings.mode === 'fixtures') {
    return {
      client: createDirectoryClient({
        baseUrl: FIXTURE_BASE_URL,
        userAgent: SERVER_USER_AGENT,
        fetch: createFixtureFetch(),
      }),
      source: 'fixtures',
    };
  }
  const client = createDirectoryClient({
    baseUrl: settings.baseUrl,
    userAgent: SERVER_USER_AGENT,
    ...(context.fetch ? { fetch: context.fetch } : {}),
  });
  return { client, source: client.baseUrl };
}

function isDirectoryConfigured(context: ToolContext): boolean {
  return context.config.directory.mode !== 'none';
}

function parseApps(args: Args, key: string): PersonaAppRef[] | undefined {
  const raw = args.optionalObjectArray(key);
  if (!raw) {
    return undefined;
  }
  return raw.map((item, index) => {
    const app = new Args(item, ['slug', 'relation', 'note']);
    try {
      const note = app.optionalString('note');
      return {
        slug: app.string('slug'),
        relation: app.enum('relation', PERSONA_APP_RELATIONS),
        ...(note === undefined ? {} : { note }),
      };
    } catch (error) {
      if (error instanceof ToolError) {
        throw new ToolError(error.code, `${key}[${index}]: ${error.message}`);
      }
      throw error;
    }
  });
}

/** The persona, its capped knowledge index and the adoption receipt. */
async function personaView(context: ToolContext, persona: LocalPersona) {
  const slug = persona.soul.slug;
  const { service, ref } = context.library.knowledge(slug);
  const index = await service.index(ref);
  const validation = await context.library.validate(slug);
  return {
    persona: {
      slug,
      name: persona.soul.name,
      description: persona.soul.description,
      revision: persona.soul.revision,
      sha256: validation.sha256,
      dir: persona.dir,
    },
    receipt: buildAdoptionReceipt(
      persona,
      { entries: index.entries, reduced: index.reduced },
      { directoryConfigured: isDirectoryConfigured(context) },
    ),
    soul_md: persona.soulMarkdown,
    knowledge_index_md: index.entries > 0 ? index.markdown : null,
  };
}

function pinnedSkillFiles(persona: LocalPersona, skill: string) {
  const pin = persona.skillsLock?.skills[skill];
  if (!pin) {
    const listed = persona.soul.skills.some((item) => item.skill_slug === skill);
    throw new ToolError(
      listed ? 'skill_not_pinned' : 'skill_not_found',
      listed
        ? `Skill "${skill}" is only referenced by this persona, so there are no local files. Pin it with ${TOOL_NAMES.directoryPinSkill}.`
        : `Persona "${persona.soul.slug}" does not list a skill "${skill}".`,
    );
  }
  const files = persona.skillFiles
    .filter((file) => file.slug === skill)
    .sort((a, b) =>
      a.path === 'SKILL.md' ? -1 : b.path === 'SKILL.md' ? 1 : a.path.localeCompare(b.path),
    )
    .map((file) => {
      const text = file.bytes.toString('utf8');
      const binary = file.bytes.includes(0) || !Buffer.from(text, 'utf8').equals(file.bytes);
      return binary
        ? {
            path: file.path,
            bytes: file.bytes.length,
            text: null,
            note: 'Binary file, not returned.',
          }
        : { path: file.path, bytes: file.bytes.length, text };
    });
  return {
    persona: persona.soul.slug,
    skill: {
      slug: skill,
      state: 'pinned' as const,
      revision: pin.revision,
      source: pin.source,
      licence: pin.licence,
      attribution: pin.attribution,
      content_sha256: pin.content_sha256,
      dir: join(persona.dir, 'skills', skill),
    },
    files,
  };
}

function entryView(stored: {
  entry: KnowledgeEntry;
  layer: string;
  path: string;
  contentSha256: string;
}) {
  return {
    id: stored.entry.id,
    title: stored.entry.title,
    status: stored.entry.status,
    confidence: stored.entry.confidence,
    version: stored.entry.version,
    visibility: stored.entry.visibility,
    layer: stored.layer,
    path: stored.path,
    content_sha256: stored.contentSha256,
  };
}

const tools: LocalTool[] = [
  {
    key: 'listPersonas',
    definition: {
      name: TOOL_NAMES.listPersonas,
      description: `List the personas in the local library, or find one from what the person remembers. With no query it returns every persona. With query it returns the best matches across names, descriptions, missions, skill names, knowledge titles and sources, each with a "matched because" line. When confidence is weak, check with the person before adopting a match. Read one with ${TOOL_NAMES.getPersona}.`,
      inputSchema: schema({
        query: {
          type: 'string',
          description:
            'What the person remembers, in their words, for example "the one based on the Postiz launch".',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 20,
          description: 'Most matches to return. Default 5.',
        },
      }),
      annotations: { ...READ, title: 'List or find local personas' },
    },
    async run(args, context) {
      const query = args.optionalString('query')?.trim();
      const limit = Math.min(args.optionalInt('limit') ?? 5, 20);
      if (!query) {
        const personas = await context.library.list();
        return { library: context.library.personasDir(), count: personas.length, personas };
      }
      const result = await context.library.search(query, { limit });
      const top = result.matches[0];
      return {
        library: context.library.personasDir(),
        ...result,
        next:
          top && result.confidence === 'strong'
            ? {
                tool: TOOL_NAMES.getPersona,
                arguments: { persona: top.slug },
                purpose: 'Read the best match.',
              }
            : {
                tool: TOOL_NAMES.listPersonas,
                arguments: {},
                purpose: top
                  ? 'The match is not certain. Ask the person which persona they mean, or list them all.'
                  : 'Nothing matched. List every persona, or ask the person for another detail.',
              },
      };
    },
  },
  {
    key: 'getPersona',
    definition: {
      name: TOOL_NAMES.getPersona,
      description:
        "Read one local persona. Returns SOUL.md in full, the knowledge index (entries are not loaded), and an adoption receipt that says what was returned in full, what is only indexed, which skills are pinned or only referenced, and the next call to fetch each. Pass skill to read one pinned skill's files instead.",
      inputSchema: schema(
        {
          persona: personaProp,
          skill: {
            type: 'string',
            description: "A pinned skill slug. Returns that skill's files instead of the persona.",
          },
        },
        ['persona'],
      ),
      annotations: { ...READ, title: 'Read a local persona' },
    },
    async run(args, context) {
      const persona = await context.library.get(args.string('persona'));
      const skill = args.optionalString('skill');
      if (skill !== undefined) {
        return pinnedSkillFiles(persona, skill);
      }
      return personaView(context, persona);
    },
  },
  {
    key: 'validatePersona',
    definition: {
      name: TOOL_NAMES.validatePersona,
      description:
        'Check a local persona without changing it. ok is false when SOUL.md, knowledge or pinned skills have errors. complete says whether the Persona Spec checklist (mission, at least one skill, soul) passes.',
      inputSchema: schema({ persona: personaProp }, ['persona']),
      annotations: { ...READ, title: 'Validate a local persona' },
    },
    async run(args, context) {
      const slug = args.string('persona');
      await context.library.get(slug).catch((error: unknown) => {
        // A folder that exists but does not parse is what validation is for.
        if ((error as { code?: string }).code === 'persona_not_found') {
          throw error;
        }
      });
      const result = await context.library.validate(slug);
      return {
        persona: slug,
        ok: result.ok,
        complete: result.complete,
        sha256: result.sha256,
        revision: result.persona?.soul.revision ?? null,
        issues: result.issues,
      };
    },
  },
  {
    key: 'createPersona',
    definition: {
      name: TOOL_NAMES.createPersona,
      description:
        'Create a persona in the local library. Ask the person for a missing mission, skill or soul; do not guess. Skills listed here are references until pinned. Knowledge entries pass the sensitive-content checks: no secrets, personal data, client names or private figures.',
      inputSchema: schema(
        {
          name: { type: 'string' },
          slug: { type: 'string', description: 'Defaults to a slug made from the name.' },
          description: { type: 'string' },
          mission: missionProp,
          soul: soulProp,
          skills: { ...slugListProp, description: 'Skill slugs the persona uses.' },
          apps: appsProp,
          knowledge: {
            type: 'array',
            items: { type: 'string' },
            description: 'Knowledge entry markdown (Knowledge Spec 0.1), one string per entry.',
          },
        },
        ['name', 'mission'],
      ),
      annotations: { ...WRITE, title: 'Create a local persona' },
    },
    async run(args, context) {
      const slug = args.optionalString('slug');
      const description = args.optionalString('description');
      const soul = args.optionalStringOrObject('soul');
      const skills = args.optionalStringArray('skills');
      const apps = parseApps(args, 'apps');
      const knowledge = args.optionalStringArray('knowledge');
      const mission = args.optionalStringOrObject('mission');
      if (mission === undefined) {
        throw new ToolError('invalid_arguments', 'mission is required.');
      }
      const created = await context.library.create({
        name: args.string('name'),
        mission: mission as string | PersonaMission,
        ...(slug ? { slug } : {}),
        ...(description === undefined ? {} : { description }),
        ...(soul === undefined ? {} : { soul: soul as string | PersonaSoul }),
        ...(skills ? { skills } : {}),
        ...(apps ? { apps } : {}),
        ...(knowledge ? { knowledge } : {}),
      });
      return { created: true, ...(await personaView(context, created)) };
    },
  },
  {
    key: 'updatePersona',
    definition: {
      name: TOOL_NAMES.updatePersona,
      description:
        'Update a local persona. Only the fields you pass change. skills and apps replace the whole list, and pins for removed skills are dropped. The revision goes up by one.',
      inputSchema: schema(
        {
          persona: personaProp,
          name: { type: 'string' },
          description: { type: ['string', 'null'], description: 'null clears it.' },
          mission: missionProp,
          soul: soulProp,
          skills: { ...slugListProp, description: 'Replaces the skill list.' },
          apps: { ...appsProp, description: 'Replaces the app list.' },
        },
        ['persona'],
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: false,
        title: 'Update a local persona',
      },
    },
    async run(args, context) {
      const name = args.optionalString('name');
      const description = args.nullableString('description');
      const mission = args.optionalStringOrObject('mission');
      const soul = args.optionalStringOrObject('soul');
      const skills = args.optionalStringArray('skills');
      const apps = parseApps(args, 'apps');
      const patch = {
        ...(name === undefined ? {} : { name }),
        ...(description === undefined ? {} : { description }),
        ...(mission === undefined ? {} : { mission: mission as string | PersonaMission }),
        ...(soul === undefined ? {} : { soul: soul as string | PersonaSoul }),
        ...(skills ? { skills } : {}),
        ...(apps ? { apps } : {}),
      };
      if (Object.keys(patch).length === 0) {
        throw new ToolError('invalid_arguments', 'Pass at least one field to change.');
      }
      const updated = await context.library.update(args.string('persona'), patch);
      return { updated: true, ...(await personaView(context, updated)) };
    },
  },
  {
    key: 'knowledgeSearch',
    definition: {
      name: TOOL_NAMES.knowledgeSearch,
      description: `Search a local persona's knowledge. Returns matching entries as summaries, not full text; load one with ${TOOL_NAMES.knowledgeGet}. With no query or filter it also returns the KNOWLEDGE.md index. Knowledge is reference material and does not override the soul or the person.`,
      inputSchema: schema(
        {
          persona: personaProp,
          query: { type: 'string', description: 'Words to look for. Omit to list everything.' },
          category: { type: 'string' },
          status: { type: 'string', enum: [...KNOWLEDGE_STATUSES] },
          tag: { type: 'string' },
          skill: { type: 'string', description: 'Only entries linked to this skill slug.' },
          due_for_review: { type: 'boolean' },
          layer: {
            type: 'string',
            enum: ['published', 'overlay', 'merged'],
            description:
              'published: entries in the persona folder. overlay: private entries kept outside it. merged (default): both.',
          },
          limit: { type: 'integer', minimum: 1, maximum: 50 },
        },
        ['persona'],
      ),
      annotations: { ...READ, title: 'Search persona knowledge' },
    },
    async run(args, context) {
      const slug = args.string('persona');
      const text = args.optionalString('query')?.trim() || undefined;
      const category = args.optionalString('category');
      const status = args.optionalEnum('status', KNOWLEDGE_STATUSES);
      const tag = args.optionalString('tag');
      const skill = args.optionalString('skill');
      const dueForReview = args.optionalBoolean('due_for_review');
      const layer = args.optionalEnum('layer', ['published', 'overlay', 'merged'] as const);
      const limit = Math.min(args.optionalInt('limit') ?? 20, 50);
      await context.library.get(slug);
      const { service, ref } = context.library.knowledge(slug);
      const all = await service.search(ref, {
        ...(text ? { text } : {}),
        ...(category ? { category } : {}),
        ...(status ? { status } : {}),
        ...(tag ? { tags: [tag] } : {}),
        ...(skill ? { skill } : {}),
        ...(dueForReview ? { dueForReview } : {}),
        ...(layer ? { layer } : {}),
      });
      const hits = all.slice(0, limit);
      const unfiltered = !text && !category && !status && !tag && !skill && !dueForReview;
      const index = unfiltered ? await service.index(ref) : null;
      return {
        persona: slug,
        total: all.length,
        hits,
        ...(index
          ? { index_md: index.markdown, index_reduced: index.reduced, index_entries: index.entries }
          : {}),
        next:
          hits.length > 0
            ? {
                tool: TOOL_NAMES.knowledgeGet,
                arguments: { persona: slug, id: hits[0]?.id },
                purpose: 'Load an entry in full before acting on it.',
              }
            : null,
      };
    },
  },
  {
    key: 'knowledgeGet',
    definition: {
      name: TOOL_NAMES.knowledgeGet,
      description:
        'Read one knowledge entry in full, as markdown. Set observations to include the private evidence recorded on this machine.',
      inputSchema: schema(
        {
          persona: personaProp,
          id: {
            type: 'string',
            description: 'Stable entry id, for example content/house-product-same-hard-facts.',
          },
          observations: { type: 'boolean' },
        },
        ['persona', 'id'],
      ),
      annotations: { ...READ, title: 'Read a knowledge entry' },
    },
    async run(args, context) {
      const slug = args.string('persona');
      const id = args.string('id');
      const observations = args.optionalBoolean('observations') === true;
      await context.library.get(slug);
      const { service, ref } = context.library.knowledge(slug);
      const stored = await service.get(ref, id, {
        includeEvidence: observations ? 'private' : 'public',
      });
      return {
        persona: slug,
        entry: entryView(stored),
        markdown: renderKnowledgeEntry(stored.entry),
        ...(stored.observations ? { observations: stored.observations } : {}),
      };
    },
  },
  {
    key: 'knowledgeWrite',
    definition: {
      name: TOOL_NAMES.knowledgeWrite,
      description:
        'Write persona knowledge. action=create adds a private entry from markdown. action=refine revises an entry (id, base_version and reason, plus markdown or fields). action=record_evidence records an outcome in general terms. Every write is checked first: secrets, credentials and personal data are refused, and client names or private figures must be rewritten in general terms. Writes stay private on this machine.',
      inputSchema: schema(
        {
          action: { type: 'string', enum: [...WRITE_ACTIONS] },
          persona: personaProp,
          markdown: {
            type: 'string',
            description: 'create, refine: the whole entry as markdown (Knowledge Spec 0.1).',
          },
          id: { type: 'string', description: 'refine, record_evidence: the entry id.' },
          base_version: {
            type: 'integer',
            description: 'refine: the version you read. A stale version is refused.',
          },
          reason: { type: 'string', description: 'refine: why the entry changed.' },
          title: { type: 'string' },
          summary: { type: 'string' },
          body: { type: 'string' },
          status: { type: 'string', enum: [...KNOWLEDGE_STATUSES] },
          confidence: { type: 'string', enum: [...KNOWLEDGE_CONFIDENCE] },
          review_by: { type: 'string', description: 'YYYY-MM-DD' },
          date: { type: 'string', description: 'record_evidence: YYYY-MM-DD' },
          kind: { type: 'string', enum: [...EVIDENCE_KINDS] },
          outcome: { type: 'string', enum: [...EVIDENCE_OUTCOMES] },
          evidence_summary: {
            type: 'string',
            description:
              'record_evidence: what happened, in general terms. Do not name the customer, site or absolute figures.',
          },
        },
        ['action', 'persona'],
      ),
      annotations: { ...WRITE, title: 'Write persona knowledge' },
    },
    async run(args, context) {
      const action = args.enum('action', WRITE_ACTIONS);
      const slug = args.string('persona');
      await context.library.get(slug);
      const { service, ref } = context.library.knowledge(slug);
      if (action === 'create') {
        const result = await service.create(ref, args.string('markdown'));
        return { persona: slug, action, entry: entryView(result.entry) };
      }
      if (action === 'refine') {
        const markdown = args.optionalString('markdown');
        const title = args.optionalString('title');
        const summary = args.optionalString('summary');
        const body = args.optionalString('body');
        const status = args.optionalEnum('status', KNOWLEDGE_STATUSES);
        const confidence = args.optionalEnum('confidence', KNOWLEDGE_CONFIDENCE);
        const reviewBy = args.optionalString('review_by');
        const patch = {
          ...(title === undefined ? {} : { title }),
          ...(summary === undefined ? {} : { summary }),
          ...(body === undefined ? {} : { body }),
          ...(status === undefined ? {} : { status }),
          ...(confidence === undefined ? {} : { confidence }),
          ...(reviewBy === undefined ? {} : { review_by: reviewBy }),
        };
        if (markdown === undefined && Object.keys(patch).length === 0) {
          throw new ToolError(
            'invalid_arguments',
            'refine needs markdown, or at least one of title, summary, body, status, confidence, review_by.',
          );
        }
        const result = await service.refine(ref, {
          id: args.string('id'),
          baseVersion: args.int('base_version'),
          reason: args.string('reason'),
          ...(markdown === undefined ? { patch } : { markdown }),
        });
        return { persona: slug, action, entry: entryView(result.entry) };
      }
      const kind = args.optionalEnum('kind', EVIDENCE_KINDS);
      const record = await service.recordEvidence(ref, args.string('id'), {
        date: args.string('date'),
        outcome: args.enum('outcome', EVIDENCE_OUTCOMES),
        summary: args.string('evidence_summary'),
        ...(kind ? { kind } : {}),
      });
      return { persona: slug, action, evidence: record };
    },
  },
  {
    key: 'directoryListPersonas',
    definition: {
      name: TOOL_NAMES.directoryListPersonas,
      description: `List public personas in the Unisoul directory. Needs a configured directory. Save one locally with ${TOOL_NAMES.directoryFetchPersona}.`,
      inputSchema: schema({
        q: { type: 'string', description: 'Search text.' },
        skill: { type: 'string', description: 'Only personas that use this skill slug.' },
        app: { type: 'string', description: 'Only personas that name this app slug.' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        cursor: { type: 'string', description: 'next_cursor from the previous page.' },
      }),
      annotations: { ...DIRECTORY_READ, title: 'List directory personas' },
    },
    async run(args, context) {
      const { client, source } = directory(context);
      const q = args.optionalString('q');
      const skill = args.optionalString('skill');
      const app = args.optionalString('app');
      const limit = args.optionalInt('limit');
      const cursor = args.optionalString('cursor');
      const page = await client.listPersonas({
        ...(q ? { q } : {}),
        ...(skill ? { skill } : {}),
        ...(app ? { app } : {}),
        ...(limit ? { limit } : {}),
        ...(cursor ? { cursor } : {}),
      });
      return { source, ...page };
    },
  },
  {
    key: 'directoryFetchPersona',
    definition: {
      name: TOOL_NAMES.directoryFetchPersona,
      description: `Download a public persona from the directory and save it in the local library. A revoked version is refused. Its skills arrive as references; pin each with directory_pin_skill. Returns the same adoption receipt as ${TOOL_NAMES.getPersona}.`,
      inputSchema: schema(
        {
          slug: { type: 'string', description: 'Directory persona slug.' },
          revision: { type: 'integer', minimum: 1, description: 'Defaults to the latest.' },
          overwrite: {
            type: 'boolean',
            description:
              'Replace a local persona with the same slug, including its pinned skills and knowledge. Ask the person first.',
          },
        },
        ['slug'],
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
        title: 'Fetch a directory persona',
      },
    },
    async run(args, context) {
      const { client, source } = directory(context);
      const revision = args.optionalInt('revision');
      const overwrite = args.optionalBoolean('overwrite') === true;
      const remote = await client.getPersona(
        args.string('slug'),
        revision === undefined ? {} : { revision },
      );
      if (remote.revocation.revoked) {
        throw new DirectoryRevokedError(
          `${remote.slug} revision ${remote.revision} was revoked.`,
          remote.revocation,
          null,
        );
      }
      const staging = await mkdtemp(join(tmpdir(), 'unisoul-fetch-'));
      let saved: LocalPersona;
      try {
        await writePersonaFolder(staging, { soulMarkdown: remote.soul_md }, { overwrite: true });
        saved = await context.library.importFolder(staging, { overwrite });
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
      return {
        fetched: {
          slug: remote.slug,
          revision: remote.revision,
          sha256: remote.sha256,
          creator: remote.creator.display_name,
          source,
        },
        ...(await personaView(context, saved)),
      };
    },
  },
  {
    key: 'directoryListSkills',
    definition: {
      name: TOOL_NAMES.directoryListSkills,
      description:
        'List public skills in the Unisoul directory, with licence and scan status. Needs a configured directory. Only skills whose licence allows redistribution can be pinned.',
      inputSchema: schema({
        q: { type: 'string', description: 'Search text.' },
        app: { type: 'string', description: 'Only skills related to this app slug.' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        cursor: { type: 'string', description: 'next_cursor from the previous page.' },
      }),
      annotations: { ...DIRECTORY_READ, title: 'List directory skills' },
    },
    async run(args, context) {
      const { client, source } = directory(context);
      const q = args.optionalString('q');
      const app = args.optionalString('app');
      const limit = args.optionalInt('limit');
      const cursor = args.optionalString('cursor');
      const page = await client.listSkills({
        ...(q ? { q } : {}),
        ...(app ? { app } : {}),
        ...(limit ? { limit } : {}),
        ...(cursor ? { cursor } : {}),
      });
      return { source, ...page };
    },
  },
  {
    key: 'directoryPinSkill',
    definition: {
      name: TOOL_NAMES.directoryPinSkill,
      description:
        'Download one skill revision from the directory, check every file against its hash and the safety scan, and pin it into a local persona. Revoked revisions and skills that may only be fetched from their publisher are refused, and nothing is written.',
      inputSchema: schema(
        {
          persona: personaProp,
          skill: { type: 'string', description: 'Directory skill slug.' },
          revision: { type: 'integer', minimum: 1, description: 'Defaults to the latest.' },
        },
        ['persona', 'skill'],
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
        title: 'Pin a directory skill',
      },
    },
    async run(args, context) {
      const { client, source } = directory(context);
      const slug = args.string('persona');
      const skill = args.string('skill');
      let revision = args.optionalInt('revision');
      await context.library.get(slug);
      if (revision === undefined) {
        const latest = await client.getSkill(skill);
        if (latest.revocation.revoked) {
          throw new DirectoryRevokedError(
            `${latest.slug} revision ${latest.revision} was revoked.`,
            latest.revocation,
            null,
          );
        }
        revision = latest.revision;
      }
      const bundle = await client.downloadSkillBundle(skill, revision);
      const persona = await context.library.pinSkill(slug, {
        slug: bundle.slug,
        revision: bundle.revision,
        manifest_sha256: bundle.manifest_sha256,
        source,
        licence: bundle.licence.license_spdx,
        attribution: bundle.licence.attribution,
        files: bundle.files.map((file) => ({
          path: file.path,
          content: file.content,
          encoding: file.encoding,
          sha256: file.sha256,
        })),
      });
      const validation = await context.library.validate(slug);
      return {
        pinned: {
          skill: bundle.slug,
          revision: bundle.revision,
          manifest_sha256: bundle.manifest_sha256,
          licence: bundle.licence.license_spdx,
          attribution: bundle.licence.attribution,
          files: bundle.files.map((file) => file.path),
          source,
        },
        persona: { slug, revision: persona.soul.revision, ok: validation.ok },
        next: {
          tool: TOOL_NAMES.getPersona,
          arguments: { persona: slug, skill: bundle.slug },
          purpose: 'Read the pinned skill files.',
        },
      };
    },
  },
];

const MEMORY_TOOL_KEYS: Record<MemoryToolKind, ToolKey> = { read: 'memory', write: 'memoryWrite' };
const memoryNames = { read: TOOL_NAMES.memory, write: TOOL_NAMES.memoryWrite };

for (const definition of memoryToolDefinitions({ prefix: TOOL_NAME_PREFIX, files: true })) {
  const kind = definition.kind;
  tools.push({
    key: MEMORY_TOOL_KEYS[kind],
    definition: {
      name: TOOL_NAMES[MEMORY_TOOL_KEYS[kind]],
      description: definition.description,
      inputSchema: definition.inputSchema,
      annotations: definition.annotations,
    },
    async run(args, context) {
      const store = context.memory();
      const result = await callMemoryTool(store, kind, args.raw(), {
        actor: context.memoryActor(),
        names: memoryNames,
        files: true,
        // The Agent is on this machine too, so it opens the stored file itself.
        resolveFileAccess: async (file) => {
          const path = await store.getFileLocalPath?.(file.id, { workspaceId: file.workspaceId });
          return path ? { kind: 'local', path } : null;
        },
      });
      if (!result.ok) {
        throw new ToolError(result.error.code, result.error.message, result.error.details);
      }
      return result.images ? new ToolOutput(memoryToolContent(result)) : result.payload;
    },
  });
}

tools.push(sprintViewTool);

// The memory package and this server agree on names, so messages that name a tool are right.
if (memoryToolNames(TOOL_NAME_PREFIX).read !== TOOL_NAMES.memory) {
  throw new Error('Memory tool names are out of step with TOOL_NAMES.');
}

const HANDOFF_TOOL_KEYS: Record<HandoffToolName, ToolKey> = {
  dispatch_task: 'dispatchTask',
  get_dispatch_task: 'getDispatchTask',
  read_task: 'readTask',
  report_result: 'reportResult',
};

for (const definition of handoffToolDefinitions({ prefix: TOOL_NAME_PREFIX })) {
  const key = HANDOFF_TOOL_KEYS[definition.base];
  if (definition.name !== TOOL_NAMES[key]) {
    throw new Error('Handoff tool names are out of step with TOOL_NAMES.');
  }
  tools.push({
    key,
    definition: {
      name: definition.name,
      description: definition.description,
      inputSchema: definition.inputSchema,
      annotations: definition.annotations,
    },
    async run(args, context) {
      const result = await callHandoffTool(context.handoff(), definition.base, args.raw(), {
        agent: context.handoffAgent(),
      });
      if (!result.ok) {
        throw new ToolError(result.error.code, result.error.message, result.error.details);
      }
      return result.payload;
    },
  });
}

tools.push(...coreTools);

export const LOCAL_TOOLS: readonly LocalTool[] = tools;

export function findTool(name: string): LocalTool | undefined {
  return tools.find((tool) => tool.definition.name === name);
}

/** Argument names a tool accepts, taken from its input schema. */
export function allowedArguments(tool: LocalTool): string[] {
  return Object.keys((tool.definition.inputSchema.properties ?? {}) as Record<string, unknown>);
}
