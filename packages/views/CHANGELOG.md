# Changelog

## Unreleased

- New package (private for now, not on npm). `SprintView` v1: the data contract for a read-only sprint board, as TypeScript types and a JSON Schema (`schema/sprint-view.v1.json`, also exported as `SPRINT_VIEW_V1_SCHEMA`).
- `toSprintView(board, options)`: a pure mapper from a sprint board (the shape of `MemoryBoard` in `@unisoul-ai/memory`) to a `SprintView`. Column counts and totals come from the sprint's own counts, never from the task list, which may be truncated. Covers no active sprint, sprint not found, an empty sprint and truncated boards.
