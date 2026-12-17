import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MCP_PROTOCOL_VERSION } from '../src/jsonrpc.js';
import {
  LOCAL_TOOLS,
  resolveConfig,
  SERVER_NAME,
  SERVER_VERSION,
  TOOL_KEYS,
  TOOL_NAME_PREFIX,
  TOOL_NAMES,
} from '../src/index.js';
import { ANDI, ANDI_FIXTURE, entryMarkdown, startSession } from './helpers.js';

const T = TOOL_NAMES;
const FIXTURES = { UNISOUL_DIRECTORY_FIXTURES: '1' };

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

describe('protocol', () => {
  it('answers initialize, ignores notifications and answers ping', async () => {
    const session = await startSession();
    const init = await session.request('initialize', {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    });
    expect(init.result).toMatchObject({
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
    });
    expect(init.result?.instructions).toContain(T.getPersona);
    expect(init.result?.instructions).not.toMatch(/\bAI\b/);

    // A notification gets no reply, so the next line on stdout is the ping answer.
    session.notify('notifications/initialized');
    const ping = await session.request('ping');
    expect(ping.result).toEqual({});
    await session.close();
  });

  it('offers its newest protocol version when the host asks for one it does not know', async () => {
    const session = await startSession();
    const init = await session.request('initialize', { protocolVersion: '1999-01-01' });
    expect(init.result?.protocolVersion).toBe('2025-06-18');
    await session.close();
  });

  it('lists every tool in the name table with a closed input schema', async () => {
    const session = await startSession();
    const list = await session.request('tools/list');
    const tools = list.result?.tools as Array<{
      name: string;
      description: string;
      inputSchema: { type: string; additionalProperties: boolean };
    }>;
    expect(tools.map((tool) => tool.name).sort()).toEqual(Object.values(T).sort());
    expect(tools).toHaveLength(18);
    for (const tool of tools) {
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.inputSchema.additionalProperties).toBe(false);
      expect(tool.description.length).toBeGreaterThan(20);
      expect(tool.description).not.toMatch(/\bAI\b/);
      expect(tool.name.startsWith('aa__')).toBe(false);
    }
    await session.close();
  });

  it('keeps one tool per table key and applies the prefix from one place', () => {
    expect(LOCAL_TOOLS.map((tool) => tool.key).sort()).toEqual([...TOOL_KEYS].sort());
    expect(new Set(Object.values(T)).size).toBe(TOOL_KEYS.length);
    for (const tool of LOCAL_TOOLS) {
      expect(tool.definition.name).toBe(T[tool.key]);
      expect(tool.definition.name.startsWith(TOOL_NAME_PREFIX)).toBe(true);
    }
  });

  it('returns JSON-RPC errors for bad JSON, bad requests, unknown methods and unknown tools', async () => {
    const session = await startSession();
    expect(await session.raw('{not json')).toMatchObject({ id: null, error: { code: -32700 } });
    expect(await session.raw('{"id":1,"method":"ping"}')).toMatchObject({
      error: { code: -32600 },
    });
    expect((await session.request('resources/list')).error?.code).toBe(-32601);
    const unknown = await session.request('tools/call', { name: 'aa__whoami', arguments: {} });
    expect(unknown.error).toMatchObject({ code: -32602, message: 'Unknown tool: aa__whoami' });
    await session.close();
  });

  it('answers a JSON-RPC batch in one line', async () => {
    const session = await startSession();
    const replies = (await session.raw(
      JSON.stringify([
        { jsonrpc: '2.0', id: 'a', method: 'ping' },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 'b', method: 'tools/list' },
      ]),
    )) as Array<{ id: string }>;
    expect(replies.map((reply) => reply.id)).toEqual(['a', 'b']);
    await session.close();
  });

  it('rejects unknown and mistyped arguments as a tool error the Agent can correct', async () => {
    const session = await startSession();
    const extra = await session.call(T.listPersonas, { workspace: 'x' });
    expect(extra.isError).toBe(true);
    expect(extra.data.error.code).toBe('invalid_arguments');
    expect(extra.data.error.message).toContain('workspace');
    const missing = await session.call(T.getPersona, {});
    expect(missing.data.error).toMatchObject({ code: 'invalid_arguments' });
    const mistyped = await session.call(T.knowledgeSearch, { persona: 'p', limit: 'ten' });
    expect(mistyped.data.error.code).toBe('invalid_arguments');
    await session.close();
  });
});

describe('config', () => {
  it('defaults the library to ~/.unisoul and the directory to the hosted API', () => {
    const config = resolveConfig({}, { homedir: '/home/someone' });
    expect(config.home).toBe('/home/someone/.unisoul');
    expect(config.directory).toEqual({ mode: 'live', baseUrl: 'https://api.unisoul.ai' });
    expect(resolveConfig({ UNISOUL_DIRECTORY_URL: '  ' }).directory).toEqual({
      mode: 'live',
      baseUrl: 'https://api.unisoul.ai',
    });
  });

  it('reads UNISOUL_HOME (with ~), UNISOUL_DIRECTORY_URL and UNISOUL_DIRECTORY_FIXTURES', () => {
    expect(
      resolveConfig({ UNISOUL_HOME: '~/vault/unisoul' }, { homedir: '/home/someone' }).home,
    ).toBe('/home/someone/vault/unisoul');
    expect(
      resolveConfig({ UNISOUL_DIRECTORY_URL: 'https://directory.example.test' }).directory,
    ).toEqual({ mode: 'live', baseUrl: 'https://directory.example.test' });
    expect(
      resolveConfig({
        UNISOUL_DIRECTORY_URL: 'https://directory.example.test',
        UNISOUL_DIRECTORY_FIXTURES: '1',
      }).directory,
    ).toEqual({ mode: 'fixtures' });
  });
});

describe('local personas', () => {
  it('lists, reads, validates and searches the Andi persona', async () => {
    const session = await startSession();
    await session.library.importFolder(ANDI_FIXTURE);

    const list = await session.call(T.listPersonas);
    expect(list.data.count).toBe(1);
    expect(list.data.personas[0]).toMatchObject({ slug: ANDI, name: 'Andi', has_knowledge: true });

    const read = await session.call(T.getPersona, { persona: ANDI });
    expect(read.isError).toBe(false);
    expect(read.data.soul_md).toBe(await readFile(join(ANDI_FIXTURE, 'SOUL.md'), 'utf8'));
    expect(read.data.knowledge_index_md).toContain('content/visible-faqs-no-faq-schema');
    // The index is returned, the entry text is not.
    expect(read.data.knowledge_index_md).not.toContain('## Claim');
    const receipt = read.data.receipt;
    expect(receipt.soul).toEqual({ delivery: 'full', file: 'SOUL.md' });
    expect(receipt.knowledge).toMatchObject({
      delivery: 'index_only',
      entries: 4,
      loaded_entries: 0,
    });
    expect(receipt.knowledge.next.map((next: { tool: string }) => next.tool)).toEqual([
      T.knowledgeSearch,
      T.knowledgeGet,
    ]);
    expect(receipt.skills).toEqual({ pinned: 0, referenced: 0, items: [] });
    expect(receipt.summary).toContain('4 entries indexed, none loaded');

    const validation = await session.call(T.validatePersona, { persona: ANDI });
    expect(validation.data).toMatchObject({ persona: ANDI, ok: true, complete: false });
    expect(validation.data.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(validation.data.sha256).toBe(read.data.persona.sha256);

    const search = await session.call(T.knowledgeSearch, { persona: ANDI, query: 'FAQ schema' });
    expect(search.data.hits[0]).toMatchObject({
      id: 'content/visible-faqs-no-faq-schema',
      layer: 'published',
    });
    expect(search.data.index_md).toBeUndefined();
    expect(search.data.next).toMatchObject({
      tool: T.knowledgeGet,
      arguments: { persona: ANDI, id: 'content/visible-faqs-no-faq-schema' },
    });

    const filtered = await session.call(T.knowledgeSearch, {
      persona: ANDI,
      category: 'measurement',
    });
    expect(filtered.data.hits.map((hit: { id: string }) => hit.id)).toEqual([
      'measurement/21-day-complete-day-verdicts',
    ]);

    const everything = await session.call(T.knowledgeSearch, { persona: ANDI, limit: 2 });
    expect(everything.data.total).toBe(4);
    expect(everything.data.hits).toHaveLength(2);
    expect(everything.data.index_entries).toBe(4);

    const entry = await session.call(T.knowledgeGet, {
      persona: ANDI,
      id: 'content/visible-faqs-no-faq-schema',
    });
    expect(entry.data.entry).toMatchObject({ status: 'supported', visibility: 'public' });
    expect(entry.data.markdown).toContain('FAQPage');

    const missing = await session.call(T.knowledgeGet, { persona: ANDI, id: 'content/nope' });
    expect(missing.isError).toBe(true);
    expect(missing.data.error.code).toBe('not_found');
    await session.close();
  });

  it('finds a persona from what the person remembers, with a reason', async () => {
    const session = await startSession();
    await session.library.importFolder(ANDI_FIXTURE);
    await session.call(T.createPersona, {
      name: 'Relay · Trend-Led Distribution Desk',
      slug: 'relay',
      mission: 'Get each launch in front of people while they are already looking.',
      skills: ['postiz-shorts-playbook'],
    });

    const found = await session.call(T.listPersonas, {
      query: "the persona based on Postiz's go-to-market",
    });
    expect(found.isError).toBe(false);
    expect(found.data.confidence).toBe('strong');
    expect(found.data.matches[0]).toMatchObject({
      slug: 'relay',
      library: 'local',
      matched_because: 'skill "postiz-shorts-playbook"',
    });
    expect(found.data.next).toMatchObject({ tool: T.getPersona, arguments: { persona: 'relay' } });

    const knowledge = await session.call(T.listPersonas, { query: 'FAQ schema', limit: 1 });
    expect(knowledge.data.matches).toHaveLength(1);
    expect(knowledge.data.matches[0].slug).toBe(ANDI);

    const nothing = await session.call(T.listPersonas, { query: 'quarterly tax filing' });
    expect(nothing.data).toMatchObject({ confidence: 'none', matches: [] });
    expect(nothing.data.next.tool).toBe(T.listPersonas);
    await session.close();
  });

  it('says when a persona does not exist', async () => {
    const session = await startSession();
    for (const name of [T.getPersona, T.validatePersona, T.knowledgeSearch]) {
      const reply = await session.call(name, { persona: 'nobody' });
      expect(reply.isError).toBe(true);
      expect(reply.data.error.code).toBe('persona_not_found');
    }
    const bad = await session.call(T.getPersona, { persona: '../etc' });
    expect(bad.data.error.code).toBe('invalid_slug');
    await session.close();
  });

  it('creates and updates a persona, and labels its skills as referenced', async () => {
    const session = await startSession();
    const created = await session.call(T.createPersona, {
      name: 'Launch Desk',
      mission: 'Ship each launch with a clear story.',
      soul: 'Agree the date first, then the story.',
      skills: ['launch-plan'],
      apps: [{ slug: 'notion', relation: 'works_with' }],
      knowledge: [entryMarkdown('content/demand-check', 'Check search demand first.')],
    });
    expect(created.isError).toBe(false);
    expect(created.data).toMatchObject({ created: true, persona: { slug: 'launch-desk' } });
    expect(created.data.receipt.skills).toMatchObject({ pinned: 0, referenced: 1 });
    expect(created.data.receipt.skills.items[0]).toMatchObject({
      slug: 'launch-plan',
      state: 'referenced',
      loaded: false,
      next: {
        tool: T.directoryPinSkill,
        arguments: { persona: 'launch-desk', skill: 'launch-plan' },
      },
    });
    expect(created.data.receipt.skills.items[0].next.purpose).toContain('from the directory');
    expect(created.data.receipt.apps.items).toEqual([
      { slug: 'notion', relation: 'works_with', note: null },
    ]);
    expect(created.data.receipt.apps.delivery).toBe('declared_only');
    expect(created.data.receipt.apps.note).toContain('hosted Unisoul');
    expect(created.data.receipt.summary).toContain('connecting apps needs hosted Unisoul');
    // The entry is private, so it is indexed from the overlay and SOUL.md is not relinked.
    expect(created.data.receipt.knowledge).toMatchObject({ delivery: 'index_only', entries: 1 });

    const again = await session.call(T.createPersona, { name: 'Launch Desk', mission: 'Same.' });
    expect(again.data.error.code).toBe('persona_exists');

    const badApp = await session.call(T.createPersona, {
      name: 'Other',
      mission: 'M',
      apps: [{ slug: 'notion', relation: 'needs' }],
    });
    expect(badApp.data.error.message).toContain('apps[0]');

    const before = created.data.persona.revision as number;
    const updated = await session.call(T.updatePersona, {
      persona: 'launch-desk',
      description: 'Launch planning for a small team.',
      skills: ['launch-plan', 'release-notes-writer'],
    });
    expect(updated.data.persona).toMatchObject({
      revision: before + 1,
      description: 'Launch planning for a small team.',
    });
    expect(updated.data.receipt.skills.referenced).toBe(2);
    expect(updated.data.soul_md).toContain('release-notes-writer');

    const empty = await session.call(T.updatePersona, { persona: 'launch-desk' });
    expect(empty.data.error.code).toBe('invalid_arguments');
    const skill = await session.call(T.getPersona, {
      persona: 'launch-desk',
      skill: 'launch-plan',
    });
    expect(skill.data.error.code).toBe('skill_not_pinned');
    await session.close();
  });
});

describe('knowledge writes', () => {
  it('creates, refines and records evidence through the knowledge service', async () => {
    const session = await startSession();
    await session.library.importFolder(ANDI_FIXTURE);

    const created = await session.call(T.knowledgeWrite, {
      action: 'create',
      persona: ANDI,
      markdown: entryMarkdown('content/demand-check', 'Check search demand first.').replace(
        'visibility: private',
        'visibility: public',
      ),
    });
    expect(created.isError).toBe(false);
    // Agent-written entries are always private and land outside the persona folder.
    expect(created.data.entry).toMatchObject({
      id: 'content/demand-check',
      visibility: 'private',
      layer: 'overlay',
      version: 1,
    });
    expect(
      await exists(join(session.library.personaDir(ANDI), 'knowledge/content/demand-check.md')),
    ).toBe(false);

    const duplicate = await session.call(T.knowledgeWrite, {
      action: 'create',
      persona: ANDI,
      markdown: entryMarkdown('content/demand-check', 'Again.'),
    });
    expect(duplicate.data.error.code).toBe('knowledge_exists');

    const refined = await session.call(T.knowledgeWrite, {
      action: 'refine',
      persona: ANDI,
      id: 'content/demand-check',
      base_version: 1,
      reason: 'Two launches confirmed it.',
      status: 'testing',
      review_by: '2027-03-01',
      summary: 'Check demand before writing a new page, every time.',
    });
    expect(refined.data.entry).toMatchObject({ version: 2, status: 'testing' });

    const noChange = await session.call(T.knowledgeWrite, {
      action: 'refine',
      persona: ANDI,
      id: 'content/demand-check',
      base_version: 2,
      reason: 'Nothing.',
    });
    expect(noChange.data.error.code).toBe('invalid_arguments');

    const evidence = await session.call(T.knowledgeWrite, {
      action: 'record_evidence',
      persona: ANDI,
      id: 'content/demand-check',
      date: '2026-12-03',
      kind: 'observation',
      outcome: 'supports',
      evidence_summary: 'Pages written after a demand check gained impressions faster.',
    });
    expect(evidence.data.evidence).toMatchObject({
      entry_key: 'content/demand-check',
      outcome: 'supports',
      visibility: 'private',
    });

    const read = await session.call(T.knowledgeGet, {
      persona: ANDI,
      id: 'content/demand-check',
      observations: true,
    });
    expect(read.data.entry.layer).toBe('overlay');
    expect(read.data.observations).toHaveLength(1);

    const overlay = await session.call(T.knowledgeSearch, { persona: ANDI, layer: 'overlay' });
    expect(overlay.data.hits.map((hit: { id: string }) => hit.id)).toEqual([
      'content/demand-check',
    ]);
    await session.close();
  });

  it('refuses sensitive knowledge and stores nothing', async () => {
    const session = await startSession();
    await session.library.importFolder(ANDI_FIXTURE);

    const secret = await session.call(T.knowledgeWrite, {
      action: 'create',
      persona: ANDI,
      markdown: entryMarkdown(
        'content/leaked-secret',
        'The key is api_key: "sk-live-abcdefghijklmnop".',
      ),
    });
    expect(secret.isError).toBe(true);
    expect(secret.data.error.code).toBe('knowledge_sensitive_blocked');
    expect(secret.data.error.details.disposition).toBe('blocked');
    expect(JSON.stringify(secret.data)).not.toContain('sk-live');

    const contact = await session.call(T.knowledgeWrite, {
      action: 'create',
      persona: ANDI,
      markdown: entryMarkdown('content/contact', 'Ask jane.doe@example.com before publishing.'),
    });
    expect(contact.data.error.code).toBe('knowledge_sensitive_blocked');

    const evidence = await session.call(T.knowledgeWrite, {
      action: 'record_evidence',
      persona: ANDI,
      id: 'content/visible-faqs-no-faq-schema',
      date: '2026-12-03',
      outcome: 'supports',
      evidence_summary: 'Worked. Log in with password: hunter2hunter2 to see it.',
    });
    expect(evidence.isError).toBe(true);
    expect(evidence.data.error.code).toBe('knowledge_sensitive_blocked');

    const persona = await session.call(T.createPersona, {
      name: 'Leaky',
      mission: 'M',
      knowledge: [entryMarkdown('content/leak', 'token ghp_abcdefghijklmnopqrstuvwxyz0123')],
    });
    expect(persona.data.error.code).toBe('knowledge_sensitive_blocked');
    expect((await session.call(T.getPersona, { persona: 'leaky' })).data.error.code).toBe(
      'persona_not_found',
    );

    const search = await session.call(T.knowledgeSearch, { persona: ANDI });
    expect(search.data.total).toBe(4);
    expect(await exists(join(session.home, 'workspaces', 'local', 'private', ANDI))).toBe(false);
    await session.close();
  });
});

describe('directory tools', () => {
  const directoryTools: Array<[string, Record<string, unknown>]> = [
    [T.directoryListPersonas, {}],
    [T.directoryFetchPersona, { slug: 'launch-desk' }],
    [T.directoryListSkills, {}],
    [T.directoryPinSkill, { persona: ANDI, skill: 'release-notes-writer' }],
  ];

  it('calls the hosted directory when nothing is configured', async () => {
    const urls: string[] = [];
    const session = await startSession({
      fetch: async (url) => {
        urls.push(String(url));
        throw new TypeError('offline in tests');
      },
    });
    const reply = await session.call(T.directoryListPersonas, {});
    expect(reply.isError).toBe(true);
    expect(urls[0]).toMatch(/^https:\/\/api\.unisoul\.ai\/public\/v1\/personas/);
    await session.close();
  });

  it('says the directory is not configured and makes no network call', async () => {
    let calls = 0;
    const session = await startSession({
      directory: { mode: 'none' },
      fetch: async () => {
        calls += 1;
        throw new TypeError('should not be called');
      },
    });
    await session.library.importFolder(ANDI_FIXTURE);
    for (const [name, args] of directoryTools) {
      const reply = await session.call(name, args);
      expect(reply.isError).toBe(true);
      expect(reply.data.error.code).toBe('directory_not_configured');
      expect(reply.data.error.message).toContain('UNISOUL_DIRECTORY_URL');
      expect(reply.data.error.message).toContain('UNISOUL_DIRECTORY_FIXTURES=1');
    }
    expect(calls).toBe(0);
    await session.close();
  });

  it('lists and fetches a persona from the fixtures', async () => {
    const session = await startSession({ env: FIXTURES });
    const list = await session.call(T.directoryListPersonas, { q: 'launch', limit: 5 });
    expect(list.data.source).toBe('fixtures');
    expect(list.data.items.map((item: { slug: string }) => item.slug)).toContain('launch-desk');

    const fetched = await session.call(T.directoryFetchPersona, { slug: 'launch-desk' });
    expect(fetched.isError).toBe(false);
    expect(fetched.data.fetched).toMatchObject({ slug: 'launch-desk', revision: 2 });
    expect(fetched.data.persona.dir).toBe(session.library.personaDir('launch-desk'));
    const skills = fetched.data.receipt.skills;
    expect(skills.pinned).toBe(0);
    expect(skills.referenced).toBeGreaterThan(0);
    expect(skills.items[0].next.purpose).toContain('Download this skill');

    const local = await session.call(T.listPersonas);
    expect(local.data.personas.map((row: { slug: string }) => row.slug)).toEqual(['launch-desk']);

    const twice = await session.call(T.directoryFetchPersona, { slug: 'launch-desk' });
    expect(twice.data.error.code).toBe('persona_exists');
    const replaced = await session.call(T.directoryFetchPersona, {
      slug: 'launch-desk',
      overwrite: true,
    });
    expect(replaced.isError).toBe(false);
    await session.close();
  });

  it('refuses a revoked persona version and saves nothing', async () => {
    const session = await startSession({ env: FIXTURES });
    const reply = await session.call(T.directoryFetchPersona, { slug: 'launch-desk', revision: 1 });
    expect(reply.isError).toBe(true);
    expect(reply.data.error.code).toBe('revoked');
    expect(reply.data.error.message).toContain('Use revision 2 instead.');
    expect((await session.call(T.listPersonas)).data.count).toBe(0);
    await session.close();
  });

  it('pins release-notes-writer and returns its files on request', async () => {
    const session = await startSession({ env: FIXTURES });
    await session.library.importFolder(ANDI_FIXTURE);

    const skills = await session.call(T.directoryListSkills);
    expect(skills.data.items.map((item: { slug: string }) => item.slug)).toContain(
      'release-notes-writer',
    );

    const pinned = await session.call(T.directoryPinSkill, {
      persona: ANDI,
      skill: 'release-notes-writer',
    });
    expect(pinned.isError).toBe(false);
    expect(pinned.data.pinned).toMatchObject({
      skill: 'release-notes-writer',
      revision: 3,
      licence: 'MIT',
      source: 'fixtures',
    });
    expect(pinned.data.pinned.files).toContain('SKILL.md');
    expect(pinned.data.persona.ok).toBe(true);

    const read = await session.call(T.getPersona, { persona: ANDI });
    expect(read.data.receipt.skills).toMatchObject({ pinned: 1, referenced: 0 });
    expect(read.data.receipt.skills.items[0]).toMatchObject({
      slug: 'release-notes-writer',
      state: 'pinned',
      revision: 3,
      loaded: false,
      next: { tool: T.getPersona, arguments: { persona: ANDI, skill: 'release-notes-writer' } },
    });
    expect(read.data.receipt.summary).toContain('1 pinned, 0 referenced only');

    const files = await session.call(T.getPersona, {
      persona: ANDI,
      skill: 'release-notes-writer',
    });
    expect(files.data.skill).toMatchObject({ state: 'pinned', revision: 3 });
    expect(files.data.files[0].path).toBe('SKILL.md');
    expect(files.data.files[0].text).toContain('name:');

    expect((await session.call(T.validatePersona, { persona: ANDI })).data.ok).toBe(true);
    await session.close();
  });

  it('refuses the revoked and source-fetch skill fixtures and pins nothing', async () => {
    const session = await startSession({ env: FIXTURES });
    await session.library.importFolder(ANDI_FIXTURE);

    const revoked = await session.call(T.directoryPinSkill, {
      persona: ANDI,
      skill: 'release-notes-writer',
      revision: 2,
    });
    expect(revoked.isError).toBe(true);
    expect(revoked.data.error.code).toBe('revoked');
    expect(revoked.data.error.message).toContain('Use revision 3 instead.');

    const sourceFetch = await session.call(T.directoryPinSkill, {
      persona: ANDI,
      skill: 'competitor-scan',
    });
    expect(sourceFetch.isError).toBe(true);
    expect(sourceFetch.data.error.code).toBe('source_fetch_required');
    expect(sourceFetch.data.error.details.licence.distribution).toBe('source_fetch');

    const dir = session.library.personaDir(ANDI);
    expect(await exists(join(dir, 'skills'))).toBe(false);
    expect(await exists(join(dir, 'skills.lock.json'))).toBe(false);
    expect((await session.call(T.getPersona, { persona: ANDI })).data.receipt.skills.items).toEqual(
      [],
    );
    await session.close();
  });

  it('reports an unreachable live directory without crashing the server', async () => {
    const session = await startSession({
      env: { UNISOUL_DIRECTORY_URL: 'https://directory.example.test' },
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });
    const reply = await session.call(T.directoryListSkills);
    expect(reply.data.error.code).toBe('directory_unreachable');
    expect((await session.request('ping')).result).toEqual({});
    await session.close();
  });
});

describe('SERVER_VERSION', () => {
  it('matches the version in package.json', async () => {
    const pkg = JSON.parse(
      await readFile(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'),
    ) as { version: string };
    expect(SERVER_VERSION).toBe(pkg.version);
  });
});
