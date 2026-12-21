/**
 * What this server uses from `@unisoul-ai/views`: the SprintView mapper and
 * check, and the sprint board View with its resource details.
 *
 * `@unisoul-ai/views` is not on npm, so the published package cannot depend on
 * it. This is the one module that imports it. The build (`scripts/inline-views.mjs`)
 * replaces `dist/views.js` with a bundle that has those parts inlined, so
 * nothing in `dist` imports the package. Import views from here, never from
 * `@unisoul-ai/views`, and do not use these types in the package's public API.
 */
export {
  isSprintView,
  SPRINT_BOARD_VIEW_MIME_TYPE,
  SPRINT_BOARD_VIEW_RESOURCE,
  SPRINT_BOARD_VIEW_URI,
  SPRINT_VIEW_STATUS_LABELS,
  sprintBoardViewContents,
  toSprintView,
  type SprintView,
  type SprintViewEmptyReason,
} from '@unisoul-ai/views';
