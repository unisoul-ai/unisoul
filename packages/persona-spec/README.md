# @unisoul-ai/persona-spec

Portable Persona specification v0: TypeScript types, JSON Schemas, `soul.md` and Knowledge Spec v0 parsers and renderers, deterministic hashing, and host-neutral checklist rules. The full spec is in [SPEC.md](./SPEC.md).

A Persona is a host-neutral blueprint for an Agent: a mission, a soul (behaviour and instructions), pinned skills, declared apps and optional knowledge. It never carries credentials, private memory or schedules.

## Install

```sh
npm install @unisoul-ai/persona-spec
```

Node.js 22.16 or later. ESM only. Licensed under Apache-2.0.

## Quickstart

```ts
import { readFile } from 'node:fs/promises';
import { evaluatePersonaChecklist, parsePersonaSoulMarkdown } from '@unisoul-ai/persona-spec';

const persona = parsePersonaSoulMarkdown(await readFile('SOUL.md', 'utf8'));
console.log(
  persona.name,
  persona.skills.map((s) => s.skill_slug),
);

// Host-neutral readiness: what is still missing before this persona can be published.
console.log(evaluatePersonaChecklist(persona));
```

`renderPersonaSoulMarkdown` writes a persona back to `soul.md`, and `hashPersonaVersion` gives a deterministic content hash for pinning.

The JSON Schemas are exported as files:

```ts
import schema from '@unisoul-ai/persona-spec/schema/persona.v0.schema.json' with { type: 'json' };
```

## What is in the package

- `dist/`: compiled ESM and type declarations.
- `schema/`: JSON Schema (Draft 2020-12) for a persona, a knowledge entry and a knowledge index.
- `fixtures/`: example personas, including a complete one with knowledge.
- `SPEC.md`: the specification.
