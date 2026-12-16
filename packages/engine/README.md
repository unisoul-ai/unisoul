# @unisoul-ai/engine

Local Persona engine. It creates, reads, updates and validates a persona stored as plain files, and pins skills into it. No database, no Azure, no hosted Connect.

## Install

```sh
npm install @unisoul-ai/engine
```

Node.js 22.16 or later. ESM only. Licensed under Apache-2.0.

## Persona folder

```txt
<persona>/
  SOUL.md                      Persona Spec v0 soul.md (soul.md in lower case is read too)
  skills.lock.json             pinned skills, only when a skill is pinned
  skills/<slug>/...            vendored files for each pinned skill
  KNOWLEDGE.md                 optional knowledge index
  knowledge/<category>/*.md    optional knowledge entries
```

A skill listed in `SOUL.md` with no pin is a reference only. `validatePersonaFolder` reports it as `info`.

## Folder API

```ts
import {
  createPersonaFolder,
  pinSkillInFolder,
  readPersonaFolder,
  updatePersonaFolder,
  validatePersonaFolder,
  writePersonaFolder,
} from '@unisoul-ai/engine';

await createPersonaFolder('./launch-desk', {
  name: 'Launch Desk',
  mission: 'Ship each launch with a clear story.',
  soul: 'Agree the date first, then the story, then the channels.',
  skills: ['launch-plan'],
  apps: [{ slug: 'notion', relation: 'works_with' }],
});

const result = await validatePersonaFolder('./launch-desk');
// result.ok: no errors. result.complete: the Persona Spec checklist passes.
```

- `readPersonaFolder` keeps file text verbatim. `writePersonaFolder(dir, personaFolderContents(persona))` copies a persona byte for byte.
- `createPersonaFolder`, `updatePersonaFolder` and `pinSkillInFolder` re-render `SOUL.md`, bump `revision` and stamp `sha256` (`hashLocalPersona`).
- `pinSkillInFolder` checks paths, declared hashes, `SKILL.md` frontmatter and the skills-core safety scan before writing `skills/<slug>/` and `skills.lock.json`.

## Library

`PersonaLibrary` keeps many personas in the `FilesKnowledgeStore` layout, so knowledge writes go to the persona folder and the private overlay stays outside it:

```txt
<root>/workspaces/<workspace>/personas/<slug>/
<root>/workspaces/<workspace>/private/<slug>/
```

```ts
const library = new PersonaLibrary({ root: '/path/to/vault/Unisoul' });
await library.importFolder('./andi-seo-aeo-cmo');
const { service, ref } = library.knowledge('andi-seo-aeo-cmo');
await service.search(ref, { text: 'FAQ schema' });
await library.exportFolder('andi-seo-aeo-cmo', './export'); // private overlay is never exported
```
