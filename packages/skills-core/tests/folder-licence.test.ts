import { describe, expect, it } from 'vitest';
import { buildSourcePlan, nearestLicenceText, skillFolderLicencePath } from '../src/plan.js';
import type { OfficialSkillSource } from '../src/types.js';

const MIT = 'MIT License\n\nPermission is hereby granted, free of charge, to any person';
const CC_BY = 'Creative Commons Attribution 4.0 International Public License';
const CUSTOM = 'House terms. Ask before you reuse this work.';
const SKILL = 'skills/demo/SKILL.md';

/** `licence` is the folder licence: text, or null when it exists but was not read. */
function plan(input: {
  hostContent: boolean;
  path?: string;
  licence?: { name: string; text: string | null };
  /** The hosted scan bundles the file. An index-only scan reads it separately. */
  bundled?: boolean;
  repoLicence?: string | null;
  frontmatter?: string;
  sourceLicense?: string;
}) {
  const path = input.path ?? SKILL;
  const folder = path.slice(0, path.lastIndexOf('/') + 1);
  const skillMd = Buffer.from(
    `---\nname: Demo\ndescription: Demo skill.\n${input.frontmatter ? `license: ${input.frontmatter}\n` : ''}---\n\nDo it.\n`,
  );
  const file = input.licence && {
    path: `${folder}${input.licence.name}`,
    text: input.licence.text,
  };
  const source: OfficialSkillSource = {
    sourceKey: 'github:acme/skills',
    vendor: 'acme',
    owner: 'acme',
    repo: 'skills',
    paths: [],
    pathMode: 'repo',
    excludePaths: [],
    licenseSpdx: input.sourceLicense ?? null,
    note: '',
    appKeys: [],
    skipLinkRegex: null,
    includeRoot: true,
    status: 'active',
    officialEligible: false,
    publisherOrg: null,
    discoveredFrom: 'link',
    hostContent: input.hostContent,
    saveOnly: false,
    directoryCategory: null,
  };
  const repoText = input.repoLicence === undefined ? CC_BY : input.repoLicence;
  const result = buildSourcePlan({
    source,
    commitSha: 'a'.repeat(40),
    entries: [path, 'README.md', ...(file ? [file.path] : [])].map((item) => ({
      path: item,
      type: 'blob',
      size: 100,
    })),
    filesBySkill: new Map([
      [
        path,
        [
          { path, size: skillMd.byteLength, bytes: skillMd },
          ...(file?.text && input.bundled
            ? [{ path: file.path, size: file.text.length, bytes: Buffer.from(file.text) }]
            : []),
        ],
      ],
    ]),
    repoLicence: { licenseText: repoText, readmeText: '# Repo\n\n## License\n\nMIT\n' },
    licenceFiles: file && !input.bundled ? [file] : [],
    knownAppKeys: new Set(),
    existing: [],
  });
  expect(result.rejections).toEqual([]);
  const release = result.releases[0];
  return [release?.licenseSpdx, release?.licenseEvidence, release?.distribution];
}

describe.each([
  { scan: 'index-only', hostContent: false, bundled: false },
  { scan: 'hosted', hostContent: true, bundled: true },
])('skill folder licence in an $scan scan', ({ hostContent, bundled }) => {
  const base = { hostContent, bundled };
  const open = hostContent ? 'hosted' : 'source_fetch';

  it.each(['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENCE', 'license.txt'])(
    'lets %s override the repo licence and frontmatter',
    (name) => {
      expect(plan({ ...base, licence: { name, text: MIT }, frontmatter: 'Apache-2.0' })).toEqual([
        'MIT',
        'license_file',
        open,
      ]);
    },
  );

  it('falls back to the repo licence when the folder has none', () => {
    expect(plan(base)).toEqual(['CC-BY-4.0', 'license_file', open]);
  });

  it('keeps an unrecognised folder licence unknown', () => {
    const licence = { name: 'LICENSE', text: CUSTOM };
    const unknown = [null, 'license_file', 'source_fetch'];
    expect(plan({ ...base, licence })).toEqual(unknown);
    expect(plan({ ...base, licence, sourceLicense: 'MIT' })).toEqual(unknown);
    expect(plan({ ...base, licence, frontmatter: 'MIT' })).toEqual(unknown);
    expect(plan({ ...base, licence, frontmatter: 'CC-BY-SA-4.0' })[0]).toBe('CC-BY-SA-4.0');
  });

  it('keeps an unreadable folder licence unknown', () => {
    expect(plan({ ...base, licence: { name: 'LICENSE', text: null } })).toEqual([
      null,
      'license_file',
      'source_fetch',
    ]);
  });

  it('keeps a restrictive folder licence restrictive', () => {
    const licence = { name: 'LICENSE.txt', text: 'Copyright Acme. All rights reserved.' };
    expect(plan({ ...base, licence, frontmatter: 'MIT' })).toEqual([
      null,
      'license_file',
      hostContent ? 'link_only' : 'source_fetch',
    ]);
  });
});

describe('root-level skill licence', () => {
  it('keeps treating the root licence of an index-only skill as the repo licence', () => {
    const input = { hostContent: false, path: 'SKILL.md', repoLicence: MIT };
    expect(plan(input)[0]).toBe('MIT');
    expect(plan({ ...input, frontmatter: 'Apache-2.0' })[0]).toBe('Apache-2.0');
  });
});

describe('licence file lookup', () => {
  it('prefers LICENSE and ignores other folders', () => {
    expect(
      skillFolderLicencePath(SKILL, [
        'LICENSE',
        'skills/LICENSE',
        'skills/demo/vendor/LICENSE',
        'skills/demo/COPYING',
        'skills/demo/LICENSE.md',
      ]),
    ).toBe('skills/demo/LICENSE.md');
    expect(skillFolderLicencePath(SKILL, ['LICENSE'])).toBeNull();
    expect(skillFolderLicencePath('SKILL.md', ['LICENSE'])).toBeNull();
  });

  it('accepts the LICENCE spelling in a parent folder', () => {
    expect(nearestLicenceText(SKILL, [{ path: 'skills/LICENCE.md', text: MIT }])).toBe(MIT);
  });
});
