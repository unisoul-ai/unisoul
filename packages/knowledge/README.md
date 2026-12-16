# @unisoul-ai/knowledge

Persona knowledge service: create, search, refine, record evidence for, publish, fork and export the knowledge entries attached to a persona (Knowledge Spec v0 in [`@unisoul-ai/persona-spec`](../persona-spec/SPEC.md)). Storage is behind a `KnowledgeStore` interface. This package ships `FilesKnowledgeStore`, which keeps entries as Markdown files on disk (`KNOWLEDGE.md` plus `knowledge/<category>/<entry>.md`), so it works in an Obsidian vault or a git repo.

## Install

```sh
npm install @unisoul-ai/knowledge
```

Node.js 22.16 or later. ESM only. Licensed under Apache-2.0.

## Quickstart

```ts
import { FilesKnowledgeStore, KnowledgeService } from '@unisoul-ai/knowledge';

const service = new KnowledgeService(new FilesKnowledgeStore('./library'));
const persona = { workspaceId: 'local', personaId: 'launch-desk', slug: 'launch-desk' };

const hits = await service.search(persona, { text: 'pricing page', limit: 5 });
const { markdown } = await service.index(persona); // KNOWLEDGE.md, sized for an Agent's context
```

Most people use this through [`@unisoul-ai/engine`](../engine) (`PersonaLibrary`) or the local MCP server in [`@unisoul-ai/cli`](../cli) (`unisoul mcp`).
