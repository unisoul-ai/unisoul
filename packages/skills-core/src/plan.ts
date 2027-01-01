import { skillPathEvidence } from './discovery.js';
import { normalizedSkillMdSha256 } from './dedupe.js';
import { skillMdExcerpt } from './category-taxonomy.js';
import { parseSkillFrontmatter } from './frontmatter.js';
import {
  manifestSha256,
  officialSkillSlug,
  repositoryUrl,
  sha256Hex,
  skillAttribution,
} from './hash.js';
import { resolveSkillLicence, licenseDeclaredInManifest } from './licence.js';
import { dedupeIdenticalSkills, filesForSkill, selectSkillPaths } from './paths.js';
import { fileKind, isPackagedSkillCopy, mimeFor, oversizeReason, scanSkillFiles } from './scan.js';
import type {
  OfficialSkillSource,
  PlannedRejection,
  PlannedRelease,
  PlannedWithdrawal,
  ScanReport,
  SkillReleaseManifest,
  SourcePlan,
} from './types.js';

export interface ExistingSkillPin {
  id: string;
  path: string;
  status: 'active' | 'rejected' | 'withdrawn';
  commitSha: string | null;
  revision: number;
}

export interface FetchedSkillFile {
  path: string;
  size: number;
  bytes: Buffer | null;
}

const EMPTY_SCAN: ScanReport = {
  ok: true,
  containsScripts: false,
  findings: [],
  rejectReason: null,
};

function pathUnderPrefix(path: string, prefix: string): boolean {
  const normalized = prefix.replace(/^\.\//, '').replace(/\/+$/, '');
  if (!normalized || normalized === '*') {
    return true;
  }
  return path === normalized || path.startsWith(`${normalized}/`);
}

/** A prefix add only retires skills inside that prefix. Other paths in the repo stay. */
export function existingPinsInScope(
  source: Pick<OfficialSkillSource, 'pathMode' | 'paths'>,
  existing: readonly ExistingSkillPin[],
): ExistingSkillPin[] {
  if (source.pathMode !== 'prefix' || source.paths.length === 0) {
    return [...existing];
  }
  return existing.filter((skill) =>
    source.paths.some((prefix) => pathUnderPrefix(skill.path, prefix)),
  );
}

export function planWithdrawals(
  existing: readonly ExistingSkillPin[],
  livePaths: ReadonlySet<string>,
  treePaths: ReadonlySet<string>,
): PlannedWithdrawal[] {
  const withdrawals: PlannedWithdrawal[] = [];
  for (const skill of existing) {
    if (skill.status === 'withdrawn') {
      continue;
    }
    if (livePaths.has(skill.path) || treePaths.has(skill.path)) {
      continue;
    }
    withdrawals.push({ skillId: skill.id, sourceKey: '', path: skill.path });
  }
  return withdrawals;
}

/**
 * A copy that lost content-hash dedupe is still in the tree. A rejected row
 * stays rejected. A published row is unlisted as a duplicate, not as removed.
 */
export function planDedupeUnlists(
  existing: readonly ExistingSkillPin[],
  livePaths: ReadonlySet<string>,
  treePaths: ReadonlySet<string>,
): PlannedWithdrawal[] {
  const unlists: PlannedWithdrawal[] = [];
  for (const skill of existing) {
    if (skill.status !== 'active') {
      continue;
    }
    if (!treePaths.has(skill.path) || livePaths.has(skill.path)) {
      continue;
    }
    unlists.push({ skillId: skill.id, sourceKey: '', path: skill.path });
  }
  return unlists;
}

const APP_PHRASES: Record<string, readonly string[]> = {
  'google-cloud': ['google cloud', 'gcp'],
  'google-analytics': ['google analytics', 'ga4'],
  bigquery: ['bigquery', 'big query'],
};

function mentionsPhrase(text: string, phrase: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:[^a-z0-9]|$)`, 'i').test(text);
}

function phrasesForApp(slug: string): string[] {
  return [...new Set([slug, slug.replace(/-/g, ' '), ...(APP_PHRASES[slug] ?? [])])].filter(
    (phrase) => phrase.length >= 3,
  );
}

/** Suggest directory apps the skill itself names. The publisher list is only a candidate set. */
export function linkKeysForSkill(
  source: Pick<OfficialSkillSource, 'appKeys' | 'skipLinkRegex'>,
  skillPath: string,
  skillName: string,
  knownAppKeys: ReadonlySet<string>,
  evidence: {
    description?: string | null;
    frontmatter?: Record<string, string>;
    body?: string | null;
  } = {},
): { keys: string[]; skipped: string[] } {
  const skipped: string[] = [];
  let blocked = false;
  if (source.skipLinkRegex) {
    const pattern = new RegExp(source.skipLinkRegex, 'i');
    blocked = pattern.test(skillPath) || pattern.test(skillName);
  }
  const frontmatter = evidence.frontmatter ?? {};
  const declared = [frontmatter.apps, frontmatter.tools, frontmatter.requires, frontmatter.mcp]
    .filter((value): value is string => Boolean(value))
    .join('\n');
  const primary = [skillName, evidence.description ?? '', declared].join('\n');
  const body = evidence.body ?? '';
  const keys: string[] = [];
  const bodyOnly: string[] = [];
  for (const key of source.appKeys) {
    if (!knownAppKeys.has(key)) {
      skipped.push(key);
      continue;
    }
    if (blocked || key === 'google-ads' || key === 'googleads' || key === 'adwords') {
      continue;
    }
    const phrases = phrasesForApp(key);
    if (phrases.some((phrase) => mentionsPhrase(primary, phrase))) {
      keys.push(key);
      continue;
    }
    if (phrases.some((phrase) => mentionsPhrase(body, phrase))) {
      bodyOnly.push(key);
    }
  }
  const chosen = keys.length > 0 ? keys : bodyOnly.slice(0, 1);
  return { keys: [...new Set(chosen)].slice(0, 2), skipped: [...new Set(skipped)] };
}

/** Licence file names, in the order they are preferred within one folder. */
export const LICENCE_FILE_NAMES = [
  'LICENSE',
  'LICENSE.md',
  'LICENSE.txt',
  'LICENCE',
  'LICENCE.md',
  'LICENCE.txt',
  'COPYING',
] as const;

/**
 * The licence file in the skill's own folder, in any letter case. Null for a
 * skill at the repository root, where the folder licence is the repo licence.
 */
export function skillFolderLicencePath(skillPath: string, paths: Iterable<string>): string | null {
  const slash = skillPath.lastIndexOf('/');
  if (slash === -1) {
    return null;
  }
  const root = skillPath.slice(0, slash + 1);
  let best: { path: string; rank: number } | null = null;
  for (const path of paths) {
    if (!path.startsWith(root)) {
      continue;
    }
    const name = path.slice(root.length).toUpperCase();
    const rank = LICENCE_FILE_NAMES.findIndex((item) => item.toUpperCase() === name);
    if (rank !== -1 && (!best || rank < best.rank)) {
      best = { path, rank };
    }
  }
  return best?.path ?? null;
}

function textNamed(
  files: readonly FetchedSkillFile[],
  skillPath: string,
  names: readonly string[],
): string | null {
  const root = skillPath.includes('/') ? skillPath.slice(0, skillPath.lastIndexOf('/')) : '';
  for (const name of names) {
    const path = root ? `${root}/${name}` : name;
    const file = files.find((item) => item.path === path && item.bytes);
    if (file?.bytes) {
      return file.bytes.toString('utf8');
    }
  }
  return null;
}

/** Nearest LICENSE walking up from the skill folder, including the repo root. */
export function nearestLicenceText(
  skillPath: string,
  files: readonly { path: string; text: string | null }[],
): string | null {
  const byPath = new Map<string, string>();
  for (const file of files) {
    if (file.text?.trim()) {
      byPath.set(file.path, file.text);
    }
  }
  let dir = skillPath.includes('/') ? skillPath.slice(0, skillPath.lastIndexOf('/')) : '';
  while (true) {
    for (const name of LICENCE_FILE_NAMES) {
      const path = dir ? `${dir}/${name}` : name;
      const text = byPath.get(path);
      if (text) {
        return text;
      }
    }
    if (!dir) {
      break;
    }
    const slash = dir.lastIndexOf('/');
    dir = slash === -1 ? '' : dir.slice(0, slash);
  }
  return null;
}

function licenseFileText(files: readonly FetchedSkillFile[], skillPath: string): string | null {
  return textNamed(files, skillPath, LICENCE_FILE_NAMES);
}

function readmeText(files: readonly FetchedSkillFile[], skillPath: string): string | null {
  return textNamed(files, skillPath, ['README.md', 'README']);
}

function manifestLicense(files: readonly FetchedSkillFile[], skillPath: string): string | null {
  const text = textNamed(files, skillPath, ['package.json', 'plugin.json', 'marketplace.json']);
  return licenseDeclaredInManifest(text);
}

function rejection(input: {
  source: OfficialSkillSource;
  path: string;
  name: string;
  commitSha: string;
  reason: string;
  scan: ScanReport;
  existing: ExistingSkillPin | undefined;
}): PlannedRejection {
  return {
    sourceKey: input.source.sourceKey,
    path: input.path,
    slug: officialSkillSlug(input.source.owner, input.source.repo, input.path),
    name: input.name,
    commitSha: input.commitSha,
    reason: input.reason,
    scan: input.scan,
    existingSkillId: input.existing?.id ?? null,
    keepActiveRelease:
      input.existing?.status === 'active' && input.existing.commitSha !== input.commitSha,
  };
}

export function buildSourcePlan(input: {
  source: OfficialSkillSource;
  commitSha: string;
  entries: readonly { path: string; type: string; size?: number; mode?: string }[];
  filesBySkill: ReadonlyMap<string, readonly FetchedSkillFile[]>;
  repoLicence?: { licenseText: string | null; readmeText: string | null };
  /**
   * LICENSE files in the skill folder, its parents and the repo root. Null text
   * means the file exists but could not be read.
   */
  licenceFiles?: readonly { path: string; text: string | null }[];
  knownAppKeys: ReadonlySet<string>;
  existing: readonly ExistingSkillPin[];
  pluginRoots?: readonly string[];
}): SourcePlan & { skippedAppKeys: string[] } {
  const selected = selectSkillPaths(input.entries, input.source, input.pluginRoots ?? []);
  const existingByPath = new Map(input.existing.map((skill) => [skill.path, skill]));
  const blobPaths = input.entries.flatMap((item) => (item.type === 'blob' ? [item.path] : []));
  const skippedAppKeys = new Set<string>();
  const drafts: {
    path: string;
    name: string;
    description: string;
    contentSha256: string;
    release: PlannedRelease | null;
    rejection: PlannedRejection | null;
  }[] = [];

  for (const skillPath of selected.kept) {
    const existing = existingByPath.get(skillPath);
    const bundle = input.filesBySkill.get(skillPath) ?? [];
    const skillFile = bundle.find((file) => file.path === skillPath);
    const folderName = skillPath.split('/').slice(-2, -1)[0] || skillPath;
    if (!skillFile || !skillFile.bytes) {
      const sizeReason = skillFile ? oversizeReason(skillPath, skillFile.size, true) : null;
      drafts.push({
        path: skillPath,
        name: folderName,
        description: '',
        contentSha256: '',
        release: null,
        rejection: rejection({
          source: input.source,
          path: skillPath,
          name: folderName,
          commitSha: input.commitSha,
          reason: sizeReason ?? 'fetch_failed',
          scan: EMPTY_SCAN,
          existing,
        }),
      });
      continue;
    }
    const precheck = bundle.find(
      (file) =>
        file.bytes === null && oversizeReason(file.path, file.size, file.path === skillPath),
    );
    if (precheck) {
      drafts.push({
        path: skillPath,
        name: folderName,
        description: '',
        contentSha256: sha256Hex(skillFile.bytes),
        release: null,
        rejection: rejection({
          source: input.source,
          path: skillPath,
          name: folderName,
          commitSha: input.commitSha,
          reason:
            oversizeReason(precheck.path, precheck.size, precheck.path === skillPath) ??
            'oversize:file',
          scan: EMPTY_SCAN,
          existing,
        }),
      });
      continue;
    }
    const buffers = bundle.flatMap((file) =>
      file.bytes ? [{ path: file.path, bytes: file.bytes }] : [],
    );
    const scan = scanSkillFiles(buffers);
    for (const path of bundleFilesForSkill(skillPath, input.entries, selected.kept)) {
      if (!isPackagedSkillCopy(path)) {
        continue;
      }
      scan.findings.push({
        code: 'packaged_skill_copy',
        path,
        blocking: false,
        context: 'dropped; not served',
      });
    }
    const text = skillFile.bytes.toString('utf8');
    const frontmatter = parseFrontmatterSafe(text);
    const name = frontmatter.name ?? folderName;
    const contentSha256 = sha256Hex(skillFile.bytes);
    if (!scan.ok) {
      drafts.push({
        path: skillPath,
        name,
        description: frontmatter.description ?? '',
        contentSha256,
        release: null,
        rejection: rejection({
          source: input.source,
          path: skillPath,
          name,
          commitSha: input.commitSha,
          reason: scan.rejectReason ?? 'scan_failed',
          scan,
          existing,
        }),
      });
      continue;
    }
    if (frontmatter.error || !frontmatter.name || !frontmatter.description) {
      drafts.push({
        path: skillPath,
        name,
        description: '',
        contentSha256,
        release: null,
        rejection: rejection({
          source: input.source,
          path: skillPath,
          name,
          commitSha: input.commitSha,
          reason: frontmatter.error ?? 'invalid_frontmatter',
          scan,
          existing,
        }),
      });
      continue;
    }
    // A licence file in the skill's own folder decides, even when its text was
    // not fetched with the bundle or is not recognised. Parent and repo licences
    // only apply when the folder has none.
    const folderLicencePath = skillFolderLicencePath(skillPath, blobPaths);
    const skillLicense = folderLicencePath
      ? (bundle.find((file) => file.path === folderLicencePath)?.bytes?.toString('utf8') ??
        input.licenceFiles?.find((file) => file.path === folderLicencePath)?.text ??
        null)
      : licenseFileText(bundle, skillPath);
    const ancestorLicense = folderLicencePath
      ? null
      : nearestLicenceText(skillPath, [
          ...(input.licenceFiles ?? []),
          ...(input.repoLicence?.licenseText
            ? [{ path: 'LICENSE', text: input.repoLicence.licenseText }]
            : []),
        ]);
    const repoLicenseText =
      ancestorLicense && ancestorLicense !== skillLicense ? ancestorLicense : null;
    const licence = resolveSkillLicence({
      sourceLicense: input.source.licenseSpdx,
      frontmatterLicense: frontmatter.license,
      licenseFileText: skillLicense,
      hasFolderLicence: folderLicencePath !== null,
      repoLicenseText,
      readmeText:
        readmeText(bundle, skillPath) ??
        (folderLicencePath ? null : (input.repoLicence?.readmeText ?? null)),
      manifestLicense: manifestLicense(bundle, skillPath),
      indexOnly: !input.source.hostContent,
      saveOnly: input.source.saveOnly,
    });
    const links = linkKeysForSkill(input.source, skillPath, frontmatter.name, input.knownAppKeys, {
      description: frontmatter.description,
      frontmatter: frontmatter.data,
      body: text,
    });
    for (const key of links.skipped) {
      skippedAppKeys.add(key);
    }
    const hosted = licence.distribution === 'hosted';
    const files = buffers.map((file) => ({
      path: file.path,
      sha256: sha256Hex(file.bytes),
      byteLength: file.bytes.byteLength,
      mimeType: mimeFor(file.path),
      kind: fileKind(file.path),
      body: hosted ? file.bytes.toString('utf8') : null,
    }));
    const manifest: SkillReleaseManifest = {
      schema_version: 1,
      revision: (existing?.revision ?? 0) + 1,
      entrypoint: 'SKILL.md',
      display_name: frontmatter.name,
      files: files.map((file) => ({
        path: file.path,
        bytes: file.byteLength,
        sha256: file.sha256,
      })),
      source: {
        kind: 'github',
        upstream_url: repositoryUrl(input.source.owner, input.source.repo),
        upstream_revision: input.commitSha,
      },
      distribution: licence.distribution,
      license_spdx: licence.licenseSpdx,
      license_evidence: licence.evidence,
      contains_scripts: scan.containsScripts,
      frontmatter: frontmatter.data,
    };
    const release: PlannedRelease = {
      action:
        existing?.status === 'withdrawn' && existing.commitSha === input.commitSha
          ? 'reactivate'
          : 'publish',
      sourceKey: input.source.sourceKey,
      path: skillPath,
      slug: officialSkillSlug(input.source.owner, input.source.repo, skillPath),
      name: frontmatter.name,
      description: frontmatter.description,
      distribution: licence.distribution,
      licenseSpdx: licence.licenseSpdx,
      licenseEvidence: licence.evidence,
      commitSha: input.commitSha,
      contentSha256,
      normalizedSkillMdSha256: normalizedSkillMdSha256(text),
      manifestSha256: manifestSha256(manifest),
      manifest,
      body: hosted ? text : null,
      byteLength: skillFile.bytes.byteLength,
      files,
      containsScripts: scan.containsScripts,
      scan,
      appKeys: links.keys,
      attribution: skillAttribution({
        owner: input.source.owner,
        repo: input.source.repo,
        path: skillPath,
        commitSha: input.commitSha,
        licenseSpdx: licence.licenseSpdx,
      }),
      repositoryUrl: repositoryUrl(input.source.owner, input.source.repo),
      tags: tagsFromFrontmatter(frontmatter.data),
      category: (frontmatter.data.category ?? '').trim() || input.source.directoryCategory || null,
      frontmatterCategory: (frontmatter.data.category ?? '').trim() || null,
      skillMdExcerpt: skillMdExcerpt(text),
      existingSkillId: existing?.id ?? null,
      nextRevision: (existing?.revision ?? 0) + 1,
    };
    drafts.push({
      path: skillPath,
      name: frontmatter.name,
      description: frontmatter.description,
      contentSha256,
      release,
      rejection: null,
    });
  }

  const publishable = drafts.flatMap((draft) => (draft.release ? [draft] : []));
  const identical = dedupeIdenticalSkills(
    publishable.map((draft) => ({
      path: draft.path,
      name: draft.name,
      contentSha256: draft.contentSha256,
      draft,
    })),
    input.source.paths,
  );
  const releases: PlannedRelease[] = [];
  const unchanged: string[] = [];
  const updates: { skillId: string; path: string; pinnedSha: string; headSha: string }[] = [];
  const linkSync: { skillId: string; appKeys: string[] }[] = [];
  const appMatches: SourcePlan['appMatches'] = [];
  for (const item of identical.kept) {
    const release = item.draft.release;
    if (!release) {
      continue;
    }
    const relation = release.appKeys.length === 1 ? 'requires' : 'works_with';
    if (release.appKeys.length > 0) {
      for (const appSlug of release.appKeys) {
        appMatches.push({
          source_key: release.sourceKey,
          path: release.path,
          slug: release.slug,
          app_slug: appSlug,
          relation,
        });
      }
    }
    const existing = existingByPath.get(item.path);
    if (existing && existing.commitSha === input.commitSha && existing.status === 'active') {
      unchanged.push(item.path);
      linkSync.push({ skillId: existing.id, appKeys: release.appKeys });
      continue;
    }
    if (
      existing &&
      existing.status === 'active' &&
      existing.commitSha &&
      existing.commitSha !== input.commitSha
    ) {
      updates.push({
        skillId: existing.id,
        path: item.path,
        pinnedSha: existing.commitSha,
        headSha: input.commitSha,
      });
      continue;
    }
    if (existing && existing.commitSha === input.commitSha && existing.status === 'withdrawn') {
      releases.push({ ...release, action: 'reactivate' });
      continue;
    }
    if (existing && existing.commitSha === input.commitSha && existing.status === 'rejected') {
      releases.push(release);
      continue;
    }
    releases.push(release);
  }

  const rejections = drafts.flatMap((draft) => (draft.rejection ? [draft.rejection] : []));
  const livePaths = new Set<string>([
    ...releases.map((release) => release.path),
    ...unchanged,
    ...updates.map((item) => item.path),
    ...rejections.map((item) => item.path),
  ]);
  for (const dropped of identical.dropped) {
    livePaths.delete(dropped.path);
  }
  const treePaths = new Set(selected.kept);
  const scopedExisting = existingPinsInScope(input.source, input.existing);
  const withdrawals = planWithdrawals(scopedExisting, livePaths, treePaths).map((item) => ({
    ...item,
    sourceKey: input.source.sourceKey,
  }));
  const dedupeUnlists = planDedupeUnlists(scopedExisting, livePaths, treePaths).map((item) => ({
    ...item,
    sourceKey: input.source.sourceKey,
  }));

  const recorded = drafts.flatMap((draft) => {
    const findings = draft.release?.scan.findings ?? [];
    return findings
      .filter((finding) => finding.blocking === false)
      .map((finding) => ({
        path: draft.path,
        file: finding.path,
        code: finding.code,
        context: finding.context ?? '',
      }));
  });

  return {
    releases,
    rejections,
    withdrawals,
    dedupeUnlists,
    unchanged,
    recorded,
    linkSync,
    deduped: identical.dropped.map((item) => ({ path: item.path, kept: item.kept })),
    skippedAppKeys: [...skippedAppKeys],
    updates,
    headSha: input.commitSha,
    appMatches,
  };
}

function tagsFromFrontmatter(data: Record<string, string>): string[] {
  const raw = data.tags ?? '';
  return [
    ...new Set(
      raw
        .split(/[,|]/)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ].slice(0, 12);
}

function parseFrontmatterSafe(text: string): {
  name: string | null;
  description: string | null;
  license: string | null;
  data: Record<string, string>;
  error: string | null;
} {
  try {
    return parseSkillFrontmatter(text);
  } catch {
    return { name: null, description: null, license: null, data: {}, error: 'invalid_frontmatter' };
  }
}

export function classifyDiscoveredRepo(input: {
  owner: string;
  repo: string;
  existingKeys: ReadonlySet<string>;
  publisherOrgs: ReadonlySet<string>;
  siblingAppKeys: readonly string[];
  paths?: readonly string[];
}): {
  action: 'skip' | 'queue' | 'check_manifest';
  officialEligible: boolean;
  appKeys: string[];
  reason: string;
  manifestPath?: string;
} {
  const sourceKey = `github:${input.owner}/${input.repo}`.toLowerCase();
  if (input.existingKeys.has(sourceKey)) {
    return { action: 'skip', officialEligible: false, appKeys: [], reason: 'already_sourced' };
  }
  const officialEligible = input.publisherOrgs.has(input.owner.toLowerCase());
  const appKeys = officialEligible ? [...input.siblingAppKeys] : [];
  const evidence = skillPathEvidence(input.paths ?? []);
  if (evidence.kind === 'none') {
    const sample = evidence.sample ? `: ${evidence.sample}` : '';
    return {
      action: 'skip',
      officialEligible: false,
      appKeys: [],
      reason: `no_recognised_skill_path${sample}`,
    };
  }
  if (evidence.kind === 'manifest') {
    return {
      action: 'check_manifest',
      officialEligible,
      appKeys,
      reason: 'plugin_manifest_unverified',
      manifestPath: evidence.path,
    };
  }
  return {
    action: 'queue',
    officialEligible,
    appKeys,
    reason: 'recognised_skill_path',
  };
}

export function bundleFilesForSkill(
  skillPath: string,
  entries: readonly { path: string; type: string }[],
  selected: readonly string[],
): string[] {
  return filesForSkill(skillPath, entries, selected);
}
