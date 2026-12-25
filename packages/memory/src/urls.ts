/**
 * Web links for records and sprints. Local stores only set them when a web
 * base URL is configured (the `webBaseUrl` option), for example the origin of
 * a self-hosted Unisoul web app.
 */
import { MemoryError, type MemorySprint } from './types.js';

/** The base URL without a trailing slash. Must be http(s). */
export function normalizeWebBaseUrl(value: unknown): string {
  if (typeof value !== 'string') {
    throw new MemoryError('validation_failed', 'webBaseUrl must be text.', {
      field: 'webBaseUrl',
    });
  }
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new MemoryError('validation_failed', 'webBaseUrl must be an http(s) URL.', {
      field: 'webBaseUrl',
    });
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new MemoryError('validation_failed', 'webBaseUrl must be an http(s) URL.', {
      field: 'webBaseUrl',
    });
  }
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}

/** A record that is not a Knowledge Hub: `<base>/my-anything/memory/<id>`. */
export function memoryRecordUrl(webBaseUrl: string, recordId: string): string {
  return `${webBaseUrl}/my-anything/memory/${encodeURIComponent(recordId)}`;
}

/** A Knowledge Hub record: `<base>/my-anything/knowledge/<id>`. */
export function knowledgeRecordUrl(webBaseUrl: string, recordId: string): string {
  return `${webBaseUrl}/my-anything/knowledge/${encodeURIComponent(recordId)}`;
}

/** The page of any record: `knowledgeRecordUrl` for a Knowledge Hub, else `memoryRecordUrl`. */
export function recordUrl(
  webBaseUrl: string,
  recordId: string,
  options: { isCompanyHub: boolean },
): string {
  return options.isCompanyHub
    ? knowledgeRecordUrl(webBaseUrl, recordId)
    : memoryRecordUrl(webBaseUrl, recordId);
}

/**
 * A project sprint: the project page with `?sprint=<slug>`. A workspace sprint:
 * `<base>/my-anything/memory/sprints/<id>`.
 */
export function memorySprintUrl(
  webBaseUrl: string,
  sprint: Pick<MemorySprint, 'id' | 'projectId' | 'slug'>,
): string {
  if (sprint.projectId) {
    return `${memoryRecordUrl(webBaseUrl, sprint.projectId)}?sprint=${encodeURIComponent(sprint.slug)}`;
  }
  return `${webBaseUrl}/my-anything/memory/sprints/${encodeURIComponent(sprint.id)}`;
}
