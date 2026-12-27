/**
 * Every tool name the local server exposes, in one place so they can be renamed together.
 *
 * Public tool naming is still open. The current proposal is the prefix `unisoul_`.
 * Until it is accepted the names are bare, because MCP hosts already add the server name
 * (for example `mcp__unisoul__list_personas`). To adopt a prefix, set `TOOL_NAME_PREFIX`.
 * Hosted `aa__*` tools are a separate catalogue and are not affected.
 */
export const TOOL_NAME_PREFIX = '';

const BASE_TOOL_NAMES = {
  listPersonas: 'list_personas',
  getPersona: 'get_persona',
  validatePersona: 'validate_persona',
  createPersona: 'create_persona',
  updatePersona: 'update_persona',
  knowledgeSearch: 'knowledge_search',
  knowledgeGet: 'knowledge_get',
  knowledgeWrite: 'knowledge_write',
  directoryListPersonas: 'directory_list_personas',
  directoryFetchPersona: 'directory_fetch_persona',
  directoryListSkills: 'directory_list_skills',
  directoryPinSkill: 'directory_pin_skill',
  memory: 'memory',
  memoryWrite: 'memory_write',
  sprintView: 'sprint_view',
  dispatchTask: 'dispatch_task',
  getDispatchTask: 'get_dispatch_task',
  readTask: 'read_task',
  reportResult: 'report_result',
  toolsSearch: 'tools_search',
  toolsInspect: 'tools_inspect',
  toolsRun: 'tools_run',
} as const;

export type ToolKey = keyof typeof BASE_TOOL_NAMES;

export const TOOL_KEYS = Object.keys(BASE_TOOL_NAMES) as ToolKey[];

export const TOOL_NAMES: Readonly<Record<ToolKey, string>> = Object.freeze(
  Object.fromEntries(
    TOOL_KEYS.map((key) => [key, `${TOOL_NAME_PREFIX}${BASE_TOOL_NAMES[key]}`]),
  ) as Record<ToolKey, string>,
);
