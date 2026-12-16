# @unisoul-ai/skills-core

Pure, dependency-light primitives for working with Agent Skills (`SKILL.md` folders): frontmatter parsing, file scanning and classification, install planning, user bundles, licence detection and gating, a read-only GitHub source client, text diffing, search ranking, a category taxonomy, community policy checks and discovery feeds. No database and no network calls unless you pass a fetch function.

## Install

```sh
npm install @unisoul-ai/skills-core
```

Node.js 22.16 or later. ESM only. Licensed under Apache-2.0.

## Quickstart

```ts
import { readFile } from 'node:fs/promises';
import { fileKind, parseSkillFrontmatter, spdxFromLicenseText } from '@unisoul-ai/skills-core';

const skill = parseSkillFrontmatter(await readFile('my-skill/SKILL.md', 'utf8'));
if (skill.error) throw new Error(skill.error);
console.log(skill.name, skill.description, skill.license);

console.log(fileKind('my-skill/scripts/run.py')); // 'script'
console.log(spdxFromLicenseText(await readFile('my-skill/LICENSE', 'utf8'))); // e.g. 'MIT'
```

Each module is also a subpath export, for example `@unisoul-ai/skills-core/frontmatter`, `@unisoul-ai/skills-core/licence` and `@unisoul-ai/skills-core/feeds/skills-sh`.
