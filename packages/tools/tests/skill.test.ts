import { readFile } from 'node:fs/promises';
import { parseSkillFrontmatter } from '@unisoul-ai/skills-core';
import { describe, expect, it } from 'vitest';
import { localToolRegistry } from '../src/index.js';

const root = new URL('../', import.meta.url);
const read = (path: string) => readFile(new URL(path, root), 'utf8');

describe('bundled unisoul-tools skill', () => {
  it('has valid frontmatter, named after its folder', async () => {
    const parsed = parseSkillFrontmatter(await read('skills/unisoul-tools/SKILL.md'));
    expect(parsed).toMatchObject({ name: 'unisoul-tools', license: 'Apache-2.0', error: null });
  });

  it('teaches the three steps and names only tools that exist', async () => {
    const text = await read('skills/unisoul-tools/SKILL.md');
    for (const name of ['tools_search', 'tools_inspect', 'tools_run', 'UNISOUL_API_KEY']) {
      expect(text).toContain(name);
    }
    const ids = text.match(/\b(?:seo|aeo|link|structured)_[a-z_]+/g) ?? [];
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(localToolRegistry.get(id), id).toBeDefined();
  });

  it('ships in the package', async () => {
    expect((JSON.parse(await read('package.json')) as { files: string[] }).files).toContain(
      'skills',
    );
  });
});
