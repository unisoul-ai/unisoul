/**
 * Where a File is hosted. A File is either uploaded, with its bytes in a
 * BlobStore, or external: a link or a location, with no bytes here. Both can say
 * which provider hosts the original and where to find it there.
 */
import { MemoryError } from './types.js';

/** `uploaded`: the bytes are in this workspace. `external`: they are only elsewhere. */
export const FILE_STORAGE_KINDS = ['uploaded', 'external'] as const;
export type FileStorageKind = (typeof FILE_STORAGE_KINDS)[number];

/** The providers with a fixed name. Any other short slug is accepted too. */
export const FILE_HOST_PROVIDERS = [
  'google_drive',
  'onedrive',
  'sharepoint',
  'dropbox',
  'icloud',
  'notion',
  'figma',
  'github',
  's3',
  'azure_blob',
  'gcs',
  'local',
  'web',
  'other',
] as const;
export type FileHostProvider = (typeof FILE_HOST_PROVIDERS)[number];

const PROVIDER = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/**
 * A provider as it is stored, or null for none. Lower case; `Google Drive` and
 * `google-drive` are `google_drive`. A custom name keeps its hyphens.
 */
export function normalizeHostProvider(value: unknown, field = 'host_provider'): string | null {
  if (value === undefined || value === null) return null;
  const name = typeof value === 'string' ? value.trim().toLowerCase().replace(/\s+/g, '_') : value;
  if (name === '') return null;
  if (typeof name !== 'string' || !PROVIDER.test(name)) {
    throw new MemoryError(
      'validation_failed',
      `${field} must be a provider such as ${FILE_HOST_PROVIDERS.slice(0, 3).join(', ')}, or a short name of letters, digits, _ and - (at most 64).`,
      { field },
    );
  }
  const known = name.replaceAll('-', '_');
  return (FILE_HOST_PROVIDERS as readonly string[]).includes(known) ? known : name;
}

/** Domains by provider. Each covers its subdomains. */
const PROVIDER_DOMAINS: ReadonlyArray<readonly [domain: string, provider: FileHostProvider]> = [
  ['drive.google.com', 'google_drive'],
  ['docs.google.com', 'google_drive'],
  ['onedrive.live.com', 'onedrive'],
  ['1drv.ms', 'onedrive'],
  ['sharepoint.com', 'sharepoint'],
  ['dropbox.com', 'dropbox'],
  ['icloud.com', 'icloud'],
  ['notion.so', 'notion'],
  ['notion.site', 'notion'],
  ['figma.com', 'figma'],
  ['github.com', 'github'],
  ['blob.core.windows.net', 'azure_blob'],
  ['storage.googleapis.com', 'gcs'],
  ['storage.cloud.google.com', 'gcs'],
];

/** The provider an http(s) address belongs to: `web` when no other fits, null without one. */
export function detectHostProvider(sourceUrl: string | null | undefined): FileHostProvider | null {
  if (!sourceUrl || !URL.canParse(sourceUrl)) return null;
  const host = new URL(sourceUrl).hostname.replace(/\.$/, '');
  const found = PROVIDER_DOMAINS.find(([domain]) => host === domain || host.endsWith(`.${domain}`));
  if (found) return found[1];
  // s3.amazonaws.com, <bucket>.s3.<region>.amazonaws.com and the older s3-<region>.
  if (
    host.endsWith('.amazonaws.com') &&
    host.split('.').some((label) => label === 's3' || label.startsWith('s3-'))
  ) {
    return 's3';
  }
  return 'web';
}

/**
 * The form of an http(s) address that external Files are compared by. The
 * address is read as browsers read it (WHATWG URL), which lower-cases the scheme
 * and host and drops a default port. Then the fragment and one slash at the end
 * of the path are dropped. The rest of the path and the query stay as they are,
 * case included: ids live in both.
 */
export function normalizeFileSourceUrl(sourceUrl: string): string {
  const { protocol, host, pathname, search } = new URL(sourceUrl.trim());
  return `${protocol}//${host}${pathname.replace(/\/$/, '')}${search}`;
}

/**
 * What a backend stores as `normalized_source_url` and keeps unique in a
 * workspace: null for an uploaded File, and for an external one without an address.
 */
export function externalFileUrlKey(file: {
  storageKind: FileStorageKind;
  sourceUrl: string | null;
}): string | null {
  return file.storageKind === 'external' && file.sourceUrl !== null
    ? normalizeFileSourceUrl(file.sourceUrl)
    : null;
}
