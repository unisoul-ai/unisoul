import { describe, expect, it } from 'vitest';
import {
  createToolRegistry,
  inspectTool,
  localToolRegistry,
  runToolLocal,
  searchTools,
  ToolInputError,
  ToolNotFoundError,
  ToolNotLocalError,
  validateSchema,
  type ToolDefinition,
} from '../src/index.js';
import { fixtureFetcher } from './helpers.js';

const IDS = [
  'seo_page_audit',
  'aeo_crawler_access',
  'structured_data_check',
  'aeo_content_readiness',
  'link_health_check',
  'seo_site_snapshot',
];

const paid: ToolDefinition = {
  id: 'rank_tracker',
  name: 'Rank tracker',
  summary: 'Tracks search positions.',
  description: 'Runs elsewhere.',
  category: 'research',
  tags: ['seo', 'rankings'],
  version: '2.1.0',
  input_schema: { type: 'object' },
  output_schema: { type: 'object' },
  pricing: {
    kind: 'paid',
    limits: { keywords_per_run: 100 },
    price: { amount: 0.05, currency: 'USD', unit: 'run' },
  },
  local: false,
  example: { description: 'Track a word.', input: {} },
};

describe('registry', () => {
  it('lists the six free tools, all local', () => {
    expect(localToolRegistry.list().map((t) => t.id)).toEqual(IDS);
    expect(localToolRegistry.list().every((t) => t.local && t.pricing.kind === 'free')).toBe(true);
  });

  it('has plain-JSON definitions whose examples match their input schemas', () => {
    for (const tool of localToolRegistry.list()) {
      expect(JSON.parse(JSON.stringify(tool))).toEqual(tool);
      expect(validateSchema(tool.input_schema, tool.example.input)).toEqual([]);
    }
  });

  it('rejects duplicate ids', () => {
    expect(() => createToolRegistry([paid, paid])).toThrow(/Duplicate/);
  });
});

describe('searchTools', () => {
  it('returns everything for an empty query', () => {
    expect(searchTools().map((t) => t.id)).toEqual(IDS);
  });

  it.each([
    ['broken links', 'link_health_check'],
    ['json-ld', 'structured_data_check'],
    ['robots', 'aeo_crawler_access'],
    ['canonical', 'seo_page_audit'],
    ['snapshot', 'seo_site_snapshot'],
    ['ANSWER engine quote', 'aeo_content_readiness'],
  ])('ranks the right tool first for "%s"', (query, id) => {
    expect(searchTools(query)[0]?.id).toBe(id);
  });

  it('returns nothing when no word matches', () => {
    expect(searchTools('zebra')).toEqual([]);
    expect(searchTools('???')).toEqual([]);
  });

  it('filters by category, tags, price, place and limit', () => {
    const registry = createToolRegistry([...localToolRegistry.list(), paid]);
    expect(searchTools('', { registry, pricing: 'paid' }).map((t) => t.id)).toEqual([
      'rank_tracker',
    ]);
    expect(searchTools('', { registry, local: true })).toHaveLength(6);
    expect(searchTools('', { registry, category: 'research' })).toHaveLength(1);
    expect(searchTools('', { tags: ['seo', 'links'] }).map((t) => t.id)).toEqual([
      'link_health_check',
    ]);
    expect(searchTools('', { limit: 2 })).toHaveLength(2);
  });
});

describe('inspectTool', () => {
  it('returns the full definition', () => {
    expect(inspectTool('seo_page_audit').tool.input_schema.required).toEqual(['url']);
    expect(inspectTool('rank_tracker', { registry: createToolRegistry([paid]) }).tool).toBe(paid);
  });
  it('throws for an unknown id', () => {
    expect(() => inspectTool('nope')).toThrow(ToolNotFoundError);
    expect(() => inspectTool('constructor')).toThrow(ToolNotFoundError);
  });
});

describe('runToolLocal input', () => {
  it.each([
    [{}, 'input.url is required.'],
    [{ url: 5 }, 'input.url must be string.'],
    [{ url: '' }, 'input.url must have at least 1 characters.'],
    [{ url: 'https://acme.example', depth: 3 }, 'input.depth is not a known field.'],
    [{ url: 'https://acme.example', max_links: 51 }, 'input.max_links must be at most 50.'],
    [{ url: 'https://acme.example', max_links: 1.5 }, 'input.max_links must be integer.'],
    [null, 'input must be object.'],
  ])('rejects %j', async (input, issue) => {
    const { fetcher, requests } = fixtureFetcher({});
    const error = await runToolLocal('link_health_check', input, { fetcher }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ToolInputError);
    expect((error as ToolInputError).issues).toEqual([issue]);
    expect(requests).toHaveLength(0);
  });

  it('rejects an unknown tool', async () => {
    await expect(runToolLocal('nope', {})).rejects.toBeInstanceOf(ToolNotFoundError);
  });

  it('refuses a cataloged tool that only runs elsewhere', async () => {
    const registry = createToolRegistry([paid]);
    await expect(runToolLocal('rank_tracker', {}, { registry })).rejects.toBeInstanceOf(
      ToolNotLocalError,
    );
  });

  it('refuses a private target with the default fetcher, before any network use', async () => {
    await expect(
      runToolLocal('seo_page_audit', { url: 'https://169.254.169.254/' }),
    ).rejects.toMatchObject({ code: 'blocked_address' });
  });
});
