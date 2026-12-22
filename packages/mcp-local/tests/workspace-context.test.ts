import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SERVER_INSTRUCTIONS,
  TOOL_NAMES as T,
  WORKSPACE_CONTEXT_RESOURCE,
  WORKSPACE_CONTEXT_URI,
} from '../src/index.js';
import { startSession, type Session } from './helpers.js';

const URI = 'unisoul://workspace/context';

async function readContext(session: Session): Promise<string> {
  const read = await session.request('resources/read', { uri: URI });
  const contents = read.result?.contents as Array<Record<string, unknown>>;
  expect(contents).toHaveLength(1);
  expect(contents[0]).toMatchObject({ uri: URI, mimeType: 'text/markdown' });
  return contents[0]!.text as string;
}

async function note(session: Session, title: string, body: string): Promise<string> {
  const created = await session.call(T.memoryWrite, {
    action: 'create',
    type: 'note',
    title,
    body,
  });
  expect(created.isError).toBe(false);
  return created.data.record.ref as string;
}

describe('workspace context resource', () => {
  it('tells Agents to read the Knowledge Hubs first', async () => {
    expect(WORKSPACE_CONTEXT_URI).toBe(URI);
    expect(SERVER_INSTRUCTIONS).toContain(
      `Before company, product or marketing work, read the workspace's Knowledge Hubs: the resource ${URI}, or ${T.memory} with action=hubs.`,
    );
    const session = await startSession();
    const init = await session.request('initialize', {
      protocolVersion: '2025-06-18',
      clientInfo: { name: 'test' },
      capabilities: {},
    });
    expect(init.result?.instructions).toContain(URI);
    await session.close();
  });

  it('is listed next to the sprint board View, without opening the database', async () => {
    const session = await startSession();
    const list = await session.request('resources/list');
    const resources = list.result?.resources as Array<Record<string, unknown>>;
    expect(resources).toHaveLength(2);
    expect(resources[0]).toMatchObject({ uri: 'ui://unisoul/sprint-board-v1.html' });
    expect(resources[1]).toEqual(WORKSPACE_CONTEXT_RESOURCE);
    expect(resources[1]).toEqual({
      uri: URI,
      name: 'workspace-context',
      title: 'Workspace context',
      description: expect.stringContaining('Knowledge Hubs'),
      mimeType: 'text/markdown',
    });
    expect(existsSync(join(session.home, 'memory.db'))).toBe(false);
    await session.close();
  });

  it('explains how to add a hub when none is set', async () => {
    const session = await startSession();
    const text = await readContext(session);
    expect(text).toBe(
      [
        '# Workspace context',
        '',
        `No Knowledge Hub is set for this workspace yet. Pick or create a note that describes the company, product or team, then call ${T.memoryWrite} with action=add_company_hub and its id.`,
        '',
        'A Knowledge Hub is the entry point to what this workspace knows: who the company is, what it sells and how it talks. Link it to projects, personas and docs with related_to links. A workspace can have several hubs.',
        '',
      ].join('\n'),
    );
    await session.close();
  });

  it('serves a single hub in full, with its linked records', async () => {
    const session = await startSession();
    const body = `## Who we are\n\n${'Acme makes anvils for coyotes. '.repeat(30).trim()}\n\n## Voice\n\nPlain.`;
    const hub = await note(session, 'Acme company hub', body);
    const pricing = await note(session, 'Pricing', 'Three plans.');
    await session.call(T.memoryWrite, {
      action: 'link',
      from_id: hub,
      to_id: pricing,
      link_type: 'related_to',
    });
    const added = await session.call(T.memoryWrite, {
      action: 'add_company_hub',
      id: hub,
      slug: 'acme',
    });
    expect(added).toMatchObject({
      isError: false,
      data: { action: 'add_company_hub', created: true, company_hub: { slug: 'acme' } },
    });

    const text = await readContext(session);
    expect(text).toContain('This workspace has one Knowledge Hub.');
    expect(text).toContain('## Acme company hub\n\nKnowledge Hub #1 · slug acme\n');
    expect(text).toContain(body);
    expect(text).toContain('Linked records:\n\n- #2 (note) Pricing\n');

    const got = await session.call(T.memory, { action: 'get', id: hub });
    expect(got.data.is_company_hub).toBe(true);
    const hubs = await session.call(T.memory, { action: 'hubs' });
    expect(hubs.data.company_hubs).toHaveLength(1);
    expect(hubs.data.company_hub).toMatchObject({
      ref: '#1',
      title: 'Acme company hub',
      slug: 'acme',
      url: null,
      links: [{ ref: '#2', type: 'note', title: 'Pricing' }],
    });
    await session.close();
  });

  it('lists several hubs in order with summaries, and follows add, archive and remove', async () => {
    const session = await startSession();
    const long = 'Unisoul connects Agents to apps. '.repeat(30).trim();
    const unisoul = await note(session, 'Unisoul', long);
    const braiv = await note(session, 'Braiv', 'Video for teams.');
    const batch = await session.call(T.memoryWrite, {
      action: 'batch',
      operations: [
        { action: 'add_company_hub', id: braiv },
        { action: 'add_company_hub', id: unisoul, slug: 'unisoul', display_order: 0 },
        { action: 'add_company_hub', id: braiv, display_order: 1 },
      ],
    });
    expect(batch).toMatchObject({ isError: false, data: { ok: true } });

    let text = await readContext(session);
    expect(text).toContain('This workspace has 2 Knowledge Hubs.');
    expect(text.indexOf('## Unisoul')).toBeGreaterThan(0);
    expect(text.indexOf('## Unisoul')).toBeLessThan(text.indexOf('## Braiv'));
    expect(text).toContain(`Full text: ${T.memory} action=get id=#1`);
    expect(text).toContain('Video for teams.');
    // Several hubs: excerpts, not full bodies.
    expect(text).not.toContain(long);
    expect(text).toContain('Unisoul connects Agents to apps.');

    const found = await session.call(T.memory, { action: 'get', id: braiv });
    await session.call(T.memoryWrite, {
      action: 'archive',
      id: braiv,
      reason: 'Rewrite',
      expected_revision: found.data.record.revision,
    });
    text = await readContext(session);
    expect(text).toContain('This workspace has one Knowledge Hub.');
    expect(text).not.toContain('## Braiv');
    expect(text).toContain(long);

    const refused = await session.call(T.memoryWrite, { action: 'add_company_hub', id: braiv });
    expect(refused).toMatchObject({ isError: true, data: { error: { code: 'record_archived' } } });

    const removed = await session.call(T.memoryWrite, { action: 'remove_company_hub', id: '#1' });
    expect(removed).toMatchObject({ isError: false, data: { removed: true } });
    expect(await readContext(session)).toContain('No Knowledge Hub is set for this workspace yet.');
    await session.close();
  });

  it('still answers unknown URIs with not found, and still serves the View', async () => {
    const session = await startSession();
    for (const uri of ['unisoul://workspace/other', 'unisoul://workspace/context/', 'unisoul://']) {
      const unknown = await session.request('resources/read', { uri });
      expect(unknown.error).toMatchObject({ code: -32002, message: 'Resource not found' });
    }
    const view = await session.request('resources/read', {
      uri: 'ui://unisoul/sprint-board-v1.html',
    });
    const [entry] = view.result?.contents as Array<Record<string, unknown>>;
    expect(entry).toMatchObject({ mimeType: 'text/html;profile=mcp-app' });
    expect(existsSync(join(session.home, 'memory.db'))).toBe(false);
    await session.close();
  });
});
