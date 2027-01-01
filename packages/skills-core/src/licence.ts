import type { StoredSkillDistribution } from './types.js';

/** SPDX ids whose text may be stored. `source_fetch` is not assigned here. */
export const HOSTED_LICENSE_IDS = [
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'BSD-3-Clause-Clear',
  '0BSD',
  'BSD',
  'CC-BY-4.0',
] as const;

const HOSTED = new Set<string>(HOSTED_LICENSE_IDS);

/** Map common licence phrases onto SPDX ids. Unknown text is returned unchanged. */
export function canonicalSpdx(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }
  const text = value.trim();
  if (!text) {
    return null;
  }
  if (
    /^apache(?:\s+license)?\s*,?\s*(?:version\s*)?2(?:\.0)?$/i.test(text) ||
    text === 'Apache-2'
  ) {
    return 'Apache-2.0';
  }
  if (/^mit(?:\s+licen[cs]e)?$/i.test(text)) {
    return 'MIT';
  }
  if (/^bsd[-\s]*3(?:[-\s]*clause)?$/i.test(text)) {
    return 'BSD-3-Clause';
  }
  if (/^bsd[-\s]*2(?:[-\s]*clause)?$/i.test(text)) {
    return 'BSD-2-Clause';
  }
  if (/^isc(?:\s+licen[cs]e)?$/i.test(text)) {
    return 'ISC';
  }
  if (/^0bsd$/i.test(text)) {
    return '0BSD';
  }
  return text;
}

export function isHostedLicense(spdx: string | null | undefined): boolean {
  if (!spdx) {
    return false;
  }
  return HOSTED.has(spdx.trim());
}

export function distributionForSpdx(spdx: string | null | undefined): StoredSkillDistribution {
  if (isHostedLicense(spdx)) {
    return 'hosted';
  }
  if (isUseRestrictedLicense(spdx)) {
    return 'link_only';
  }
  return 'source_fetch';
}

const USE_RESTRICTED = new Set([
  'PolyForm-Shield-1.0.0',
  'PolyForm-Noncommercial-1.0.0',
  'PolyForm-Free-Trial-1.0.0',
  'BUSL-1.1',
  'SSPL-1.0',
  'UNLICENSED',
]);

/** Licences that forbid Unisoul from installing the skill from the publisher. */
export function isUseRestrictedLicense(spdx: string | null | undefined): boolean {
  if (!spdx) {
    return false;
  }
  const value = spdx.trim();
  if (USE_RESTRICTED.has(value)) {
    return true;
  }
  return /polyform|proprietary|all rights reserved/i.test(value);
}

const MISSING_SOURCE_LICENSES = new Set(['NOASSERTION', 'OTHER', 'NONE', 'UNKNOWN', 'MIXED']);

function usableSourceLicense(value: string | null): string | null {
  const spdx = canonicalSpdx(value);
  if (!spdx || MISSING_SOURCE_LICENSES.has(spdx.toUpperCase())) {
    return null;
  }
  return spdx;
}

function installDistribution(spdx: string | null): StoredSkillDistribution {
  return isUseRestrictedLicense(spdx) ? 'link_only' : 'source_fetch';
}

function looksUseRestricted(text: string): boolean {
  return /polyform|proprietary|all rights reserved|install-only/i.test(text);
}

/** Read a SPDX id from a small LICENSE file. Unknown text stays unknown. */
export function spdxFromLicenseText(text: string | null | undefined): string | null {
  if (!text) {
    return null;
  }
  const head = text.slice(0, 4000);
  const spdx = /SPDX-License-Identifier:\s*([A-Za-z0-9.+-]+)/i.exec(head);
  if (spdx?.[1]) {
    return spdx[1];
  }
  if (/Permission is hereby granted, free of charge/i.test(head) || /\bMIT License\b/i.test(head)) {
    return 'MIT';
  }
  if (/Apache License,?\s+Version 2\.0/i.test(head)) {
    return 'Apache-2.0';
  }
  if (/Redistribution and use in source and binary forms/i.test(head)) {
    return /\bNeither the name\b/i.test(head) ? 'BSD-3-Clause' : 'BSD-2-Clause';
  }
  if (/Creative Commons Attribution 4\.0/i.test(head) || /CC-BY-4\.0/i.test(head)) {
    return 'CC-BY-4.0';
  }
  if (
    /\bISC License\b/i.test(head) ||
    /Permission to use, copy, modify, and\/or distribute/i.test(head)
  ) {
    return 'ISC';
  }
  if (/This is free and unencumbered software released into the public domain/i.test(head)) {
    return 'Unlicense';
  }
  // After the Unlicense check, so a public-domain dedication that only
  // mentions CC0 keeps its own id. CC0 is detected, not hosted.
  if (/CC0[-\s]?1\.0|CC0 1\.0 Universal|Creative Commons.*CC0|Creative Commons Zero/i.test(head)) {
    return 'CC0-1.0';
  }
  if (/\b0BSD\b/.test(head) || /Zero-Clause BSD/i.test(head)) {
    return '0BSD';
  }
  if (/Mozilla Public License,?\s+Version 2\.0/i.test(head) || /\bMPL-2\.0\b/.test(head)) {
    return 'MPL-2.0';
  }
  if (/PolyForm-Shield-1\.0\.0/i.test(head) || /PolyForm Shield/i.test(head)) {
    return 'PolyForm-Shield-1.0.0';
  }
  if (/GNU AFFERO GENERAL PUBLIC LICENSE/i.test(head)) {
    return 'AGPL-3.0-only';
  }
  if (/GNU GENERAL PUBLIC LICENSE/i.test(head)) {
    return 'GPL-3.0-only';
  }
  return null;
}

export const LICENSE_EVIDENCE = ['license_file', 'readme', 'manifest', 'none'] as const;
export type LicenseEvidence = (typeof LICENSE_EVIDENCE)[number];

export interface ResolvedSkillLicence {
  distribution: StoredSkillDistribution;
  licenseSpdx: string | null;
  evidence: LicenseEvidence;
}

/** A licence mention in a README. This never authorises hosting. */
export function licenseDeclaredInReadme(text: string | null | undefined): string | null {
  if (!text) {
    return null;
  }
  const head = text.slice(0, 12_000);
  const spdx = /SPDX-License-Identifier:\s*([A-Za-z0-9.+-]+)/i.exec(head);
  if (spdx?.[1]) {
    return spdx[1];
  }
  const section = /(?:^|\n)#{1,3}\s*Licen[cs]e\b[^\n]*\n+([^\n]{0,240})/i.exec(head);
  if (section?.[1]) {
    return spdxFromLicenseText(section[1]) ?? permissiveName(section[1]);
  }
  if (/licen[cs]ed under the MIT\b/i.test(head) || /\bMIT Licen[cs]e\b/i.test(head)) {
    return 'MIT';
  }
  if (/licen[cs]ed under the Apache License,?\s+Version 2\.0/i.test(head)) {
    return 'Apache-2.0';
  }
  return null;
}

/** package.json / plugin manifest `"license"` field. Never authorises hosting. */
export function licenseDeclaredInManifest(text: string | null | undefined): string | null {
  if (!text) {
    return null;
  }
  const head = text.slice(0, 8000);
  const json = /"license"\s*:\s*"([^"]+)"/i.exec(head);
  if (json?.[1]) {
    return json[1].trim();
  }
  const yaml = /(?:^|\n)license:\s*['"]?([A-Za-z0-9.+-]+)/i.exec(head);
  return yaml?.[1]?.trim() || null;
}

function permissiveName(text: string): string | null {
  if (/\bMIT\b/.test(text)) {
    return 'MIT';
  }
  if (/Apache-2\.0|Apache License/i.test(text)) {
    return 'Apache-2.0';
  }
  if (/CC-BY-4\.0|Creative Commons Attribution 4\.0/i.test(text)) {
    return 'CC-BY-4.0';
  }
  if (/BSD-3-Clause/i.test(text)) {
    return 'BSD-3-Clause';
  }
  if (/BSD-2-Clause|\bBSD\b/.test(text)) {
    return 'BSD-2-Clause';
  }
  return null;
}

/**
 * Unisoul skills host a permissive LICENSE file.
 * Third-party official skills (`indexOnly`) never store file text: they install
 * with `source_fetch`, except Visual Sandbox and Attio (`saveOnly`).
 */
export function resolveSkillLicence(input: {
  sourceLicense: string | null;
  frontmatterLicense: string | null;
  licenseFileText: string | null;
  /**
   * The skill's own folder has a licence file. It overrides every repo-level
   * licence. When its text is unreadable (`licenseFileText` null) or not
   * recognised, the licence is unknown unless a manifest or README names a
   * non-permissive one.
   */
  hasFolderLicence?: boolean;
  readmeText?: string | null;
  manifestLicense?: string | null;
  /** Nearest parent-folder or repo-root LICENSE. Frontmatter wins over this. */
  repoLicenseText?: string | null;
  /** Third-party official skills are an index. File text is not stored. */
  indexOnly?: boolean;
  /** Visual Sandbox and Attio. Install does not fetch the publisher files. */
  saveOnly?: boolean;
}): ResolvedSkillLicence {
  const finish = (resolved: ResolvedSkillLicence): ResolvedSkillLicence => {
    if (input.saveOnly) {
      return { ...resolved, distribution: 'link_only' };
    }
    if (input.indexOnly) {
      return { ...resolved, distribution: 'source_fetch' };
    }
    return resolved;
  };
  // A declaration may name an unrecognised folder licence, but must not turn it
  // into a permissive one.
  const canDescribe = (spdx: string): boolean => !input.hasFolderLicence || !isHostedLicense(spdx);
  const fileSpdx = spdxFromLicenseText(input.licenseFileText);
  if (fileSpdx) {
    return finish({
      distribution: distributionForSpdx(fileSpdx),
      licenseSpdx: fileSpdx,
      evidence: 'license_file',
    });
  }
  if (input.licenseFileText?.trim() && looksUseRestricted(input.licenseFileText)) {
    return finish({
      distribution: 'link_only',
      licenseSpdx: null,
      evidence: 'license_file',
    });
  }
  const manifest =
    canonicalSpdx(input.manifestLicense) || canonicalSpdx(input.frontmatterLicense) || null;
  if (manifest && !MISSING_SOURCE_LICENSES.has(manifest.toUpperCase()) && canDescribe(manifest)) {
    return finish({
      distribution: installDistribution(manifest),
      licenseSpdx: manifest,
      evidence: 'manifest',
    });
  }
  const repoSpdx = input.hasFolderLicence ? null : spdxFromLicenseText(input.repoLicenseText);
  if (repoSpdx) {
    return finish({
      distribution: distributionForSpdx(repoSpdx),
      licenseSpdx: repoSpdx,
      evidence: 'license_file',
    });
  }
  const readme = licenseDeclaredInReadme(input.readmeText);
  if (readme && canDescribe(readme)) {
    return finish({
      distribution: installDistribution(readme),
      licenseSpdx: readme,
      evidence: 'readme',
    });
  }
  const source = usableSourceLicense(input.sourceLicense);
  // A restrictive source licence still applies over an unknown folder licence.
  if (source && (!input.hasFolderLicence || isUseRestrictedLicense(source))) {
    return finish({
      distribution: installDistribution(source),
      licenseSpdx: isHostedLicense(source) ? null : source,
      evidence: 'none',
    });
  }
  if (input.hasFolderLicence || input.licenseFileText?.trim()) {
    return finish({
      distribution: 'source_fetch',
      licenseSpdx: null,
      evidence: 'license_file',
    });
  }
  return finish({ distribution: 'source_fetch', licenseSpdx: null, evidence: 'none' });
}
