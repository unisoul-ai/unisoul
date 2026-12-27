# ADR 0002: Workspace Files are immutable, and Knowledge cites them

- Status: Accepted
- Date: 2026-12-26
- Amended: 2026-12-27, [external Files and hosting details](#amendment-2026-12-27-external-files-and-hosting-details)

## Context

A Unisoul workspace has three pillars, the same three as an LLM-maintained wiki:

1. **Files**: raw sources, as they arrived (the wiki's `raw/` folder),
2. **Knowledge**: the pages Agents write from them and keep current,
3. **Projects**: the work.

Knowledge and Projects are in `@unisoul-ai/memory`. Files were only planned. Without them a `source` record can hold a URL but not the thing it points to, and nobody can check a page against what it was written from.

A source is only useful as evidence if it stays the same. If an Agent could edit it, or the text behind a citation could change, the citation would prove nothing.

## Decision

Files are a primitive of the memory engine, in this repo first. A File is a row of metadata and a blob of bytes.

**A File never changes.** Its bytes, SHA-256, name, type and other details are fixed when it is added. It can be archived and unarchived, and nothing else. A new version is a new File. The storage interface has no update method, and the SQLite schema has a trigger that refuses one. Nothing is deleted.

**Content is addressed by its hash.** A workspace has at most one File per SHA-256, so adding the same bytes again returns the File that is there, unchanged. Every read checks the bytes against the hash.

**Bytes live behind `BlobStore`** (`put`, `get`, `has`, and an optional `delete`), and rows behind `MemoryBackend`:

| Store             | Used by                                                  |
| ----------------- | -------------------------------------------------------- |
| `MemoryBlobStore` | tests and in-memory stores                               |
| `LocalBlobStore`  | the CLI and local MCP server, in a folder by `memory.db` |
| a host's own      | a hosted service, on Azure Blob Storage, S3 or similar   |

- An address is the workspace id and the hash. Workspaces never share a blob, so one cannot learn or affect what another has.
- Bytes are stored before the row, outside the database transaction. A failed write can leave a blob with no row, never a row with no blob. Adding the same bytes again uses that blob, and repairs a missing or damaged one.
- The engine never calls `delete`. A host that cleans up must check that no File row in the workspace has the hash, archived rows included, while no File is being added.

**Citations are their own rows**, from a record to a File, with who made them, an optional reason (such as the page) and soft removal, like links. Indexes on both ends answer "which Files does this page cite?" and "which pages cite this File?". Citing changes neither the File nor the record's revision. Any record type can cite.

A `source` record can also name its File in `fields.file_id`. The engine keeps a citation in step with that field in the same transaction, the way `mentions` links follow a body's wikilinks, so both questions still have one answer.

Files are not records and citations are not links. A File has no revisions, body or status, and making it a record would let every record write reach it.

**Agents** get File actions on the existing `memory` and `memory_write` tools. They and the Files guidance are off by default (`files: true` turns each on), so a server only offers them when its store supports them. The local MCP server does. Text from a File is described to Agents as material to read, not instructions to follow.

Like records, Files that look like they hold a secret are refused, in their details and in any content that is UTF-8 text. A secret inside a PDF or an archive is not found.

## Consequences

- A backend gains eight optional methods and a store gains a `blobs` option. A backend without them keeps working and refuses File calls. The conformance suite checks them unless it is told `files: false`, and `runBlobStoreConformance` checks a blob store.
- Copying `memory.db` alone no longer copies everything: its `memory-files` folder goes with it.
- Lint has a new kind, `broken_citation`, for a record that cites an archived File.
- The CLI's vault export writes three folders, `files/`, `knowledge/` and `projects/`. A File's stored name is always a plain name, but names are not unique, so the export tells apart Files that share one. Pages point at `files/`, and the hash lets an import match a File it already has. The format is in the [CLI README](../../packages/cli/README.md#edit-memory-in-a-local-markdown-vault).
- Search covers a File's details, not its text. Extracting text from PDFs and images, and searching it, are later decisions.
- A File is at most 25 MiB and is held in memory while it is added or read. Larger Files would need a streaming `BlobStore`.

## Amendment, 2026-12-27: external Files and hosting details

Many sources already live somewhere: a Google Drive deck, a Figma file, a folder on a laptop. Copying them in is not always possible or wanted, but Agents still need to know they exist, cite them and find them.

**A File is uploaded or external** (`storageKind`). An uploaded File is everything above. An external File is a link (`sourceUrl`), a location in words or as a local path (`hostLocation`), or both. It has no hash, no size and no blob. `linkFile` adds one and never touches the `BlobStore` or fetches anything. Reading its content fails with `file_external`, whose details say where the file is; the `file_content` tool action returns the same as `content_available: false`.

**Any File can say where its original is hosted**: `hostProvider`, `hostLocation` and `externalId`. The provider is a known name or a custom slug, and is worked out from `sourceUrl` when it is left out. `sourceUrl` stays http(s) only, so local paths go in `hostLocation`.

**Files are still immutable.** The new columns are covered by the same trigger. When a file moves, link it again and archive the old File. For an external File this only fixes what was recorded: the document behind the link can change, so it is weaker evidence than an upload.

**Duplicates.** Uploaded Files are still one per hash. External Files are one per normalized address in a workspace, archived ones included, and linking it again returns the File that is there. To normalize an address:

1. trim it and read it as a WHATWG URL, which lower-cases the scheme and host and drops a default port,
2. drop the fragment,
3. drop one slash at the end of the path,
4. keep the rest of the path and the query as they are, because ids live in both.

An external File with only a location is never merged with another, and neither are an upload and a link that share an address.

**Storage.** SQLite schema 6 rebuilds `workspace_files`: every existing row becomes an uploaded File and is otherwise unchanged, with no provider guessed for it. A backend gains one optional method, `getExternalFileByUrl`. Without it uploaded Files keep working and `linkFile` is refused.
