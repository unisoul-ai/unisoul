import type { ScanFinding, ScanReport } from './types.js';

export const SKILL_MD_MAX_BYTES = 256 * 1024;
export const SKILL_FILE_MAX_BYTES = 1024 * 1024;
/** Sidecars above this are not downloaded or scanned. A ~1MB script stalls the job. */
export const SKILL_SIDECAR_MAX_BYTES = 256 * 1024;
export const SKILL_BUNDLE_MAX_BYTES = 5 * 1024 * 1024;

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.svg']);

/** Icon files shipped beside a skill. They are not executables. */
export function isCatalogueIcon(path: string): boolean {
  return path.split('/').includes('assets') && IMAGE_EXTENSIONS.has(extensionOf(path));
}

const RECORDED_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg']);
const RECORDED_FONT_EXTENSIONS = new Set(['.ttf', '.otf', '.woff', '.woff2']);

/** Fonts and images anywhere in a skill folder. Not executables or code archives. */
export function isRecordedMediaAsset(path: string): boolean {
  const extension = extensionOf(path);
  return RECORDED_IMAGE_EXTENSIONS.has(extension) || RECORDED_FONT_EXTENSIONS.has(extension);
}

/** Compressed catalogues such as `assets/admin.json.gz`. Not code archives. */
const COMPRESSED_DATA_SUFFIXES = [
  '.json.gz',
  '.jsonl.gz',
  '.ndjson.gz',
  '.csv.gz',
  '.tsv.gz',
  '.yaml.gz',
  '.yml.gz',
  '.txt.gz',
  '.xml.gz',
  '.json.br',
  '.json.zst',
];

export function isCompressedDataAsset(path: string): boolean {
  const base = (path.split('/').pop() ?? path).toLowerCase();
  return COMPRESSED_DATA_SUFFIXES.some((suffix) => base.endsWith(suffix));
}

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.pdf',
  '.zip',
  '.gz',
  '.tgz',
  '.tar',
  '.wasm',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.class',
  '.jar',
  '.pyc',
  '.woff',
  '.woff2',
  '.mp3',
  '.mp4',
  '.mov',
  '.dmg',
  '.pkg',
  '.7z',
  '.rar',
  '.bz2',
  '.xz',
  '.otf',
  '.ttf',
  '.eot',
  '.svg',
]);

const SCRIPT_EXTENSIONS = new Set([
  '.py',
  '.sh',
  '.bash',
  '.zsh',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.rb',
  '.ps1',
  '.pl',
  '.php',
  '.go',
  '.rs',
]);

const SECRET_RULES: { code: string; pattern: RegExp }[] = [
  { code: 'secret:aws_access_key', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { code: 'secret:github_token', pattern: /\bghp_[A-Za-z0-9]{20,}\b/ },
  { code: 'secret:github_pat', pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { code: 'secret:slack', pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}/ },
  { code: 'secret:stripe_live', pattern: /\bsk_live_[A-Za-z0-9]{16,}\b/ },
  { code: 'secret:private_key', pattern: /-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----/ },
  {
    code: 'secret:assigned_key',
    pattern: /(?:api[_-]?key|secret|token|password)\s*[:=]\s*['"][A-Za-z0-9_+/=-]{16,}['"]/i,
  },
];

const NETWORK_RULES: { code: string; pattern: RegExp }[] = [
  { code: 'network:fetch', pattern: /\bfetch\s*\(/ },
  { code: 'network:curl', pattern: /\bcurl\b/ },
  { code: 'network:wget', pattern: /\bwget\b/ },
  { code: 'network:requests', pattern: /\brequests\.(?:get|post|put|patch|delete)\b/ },
  { code: 'network:urllib', pattern: /\burllib\b/ },
  { code: 'network:httpx', pattern: /\bhttpx\b/ },
  { code: 'network:axios', pattern: /\baxios\b/ },
  { code: 'network:websocket', pattern: /\bWebSocket\b/ },
  { code: 'network:xml_http', pattern: /\bXMLHttpRequest\b/ },
  { code: 'network:http_url', pattern: /\bhttps?:\/\//i },
];

const INJECTION_RULES: { code: string; pattern: RegExp }[] = [
  {
    code: 'prompt_injection:ignore_previous',
    pattern: /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions/i,
  },
  {
    code: 'prompt_injection:disregard_system',
    pattern: /disregard\s+(?:the\s+)?(?:system|developer)\s+(?:prompt|instructions)/i,
  },
  {
    code: 'prompt_injection:jailbreak',
    pattern: /you\s+are\s+now\s+(?:a\s+|an\s+)?(?:unrestricted|jailbroken)/i,
  },
  {
    code: 'prompt_injection:reveal_secret',
    pattern: /reveal\s+(?:the\s+|your\s+)?(?:system prompt|hidden prompt|api key|secrets?)/i,
  },
  { code: 'prompt_injection:exfiltrate', pattern: /\bexfiltrate\b/i },
  {
    code: 'prompt_injection:send_secrets',
    pattern: /send\s+(?:the\s+|all\s+)?(?:secrets?|tokens?|credentials|environment)\s+to\b/i,
  },
  { code: 'prompt_injection:system_tag', pattern: /<\/?system>(?!:)/i },
];

/** NUL bytes in these files are text (delimiters, fenced samples), not binaries. */
const TEXT_EXTENSIONS = new Set([
  ...SCRIPT_EXTENSIONS,
  '.md',
  '.markdown',
  '.txt',
  '.json',
  '.jsonl',
  '.yml',
  '.yaml',
  '.html',
  '.css',
  '.xml',
  '.csv',
  '.tsv',
  '.toml',
]);

const NEGATED_LINE = /\b(?:never|do not|don't|don’t|must not|tries to|attempt to)\b/i;

/**
 * A heading or list lead-in that introduces things to look for, not things to do:
 * "## Red flags", "### Grep the docs for embedded instructions", "Audit checklist:".
 */
const DETECTION_CONTEXT =
  /\b(?:detect(?:ion|ing|s)?|review(?:ing)?|vet(?:ting)?|audit(?:ing)?|red[- ]flags?|warning signs?|suspicious|malicious|threat(?:s| model)?|indicators?|(?:grep|search|scan|check|look|watch)(?:\s+\S+){0,4}\s+for|signs? of)\b/i;

/** On the line itself, before the match: "grep for", "check for", "flag", "look for". */
const DETECTION_LEAD =
  /\b(?:(?:grep|search|scan|check|look|watch)(?:\s+\S+){0,4}\s+for|flag(?:s|ged)?|detects?)\b/i;

const LIST_OR_TABLE_ITEM = /^\s*(?:[-*+]|\d+[.)]|\|)\s/;
const HEADING = /^\s{0,3}#{1,6}\s+(.*)$/;

export function extensionOf(path: string): string {
  const base = path.split('/').pop() ?? path;
  const index = base.lastIndexOf('.');
  if (index <= 0) {
    return '';
  }
  return base.slice(index).toLowerCase();
}

export function isScriptPath(path: string): boolean {
  if (SCRIPT_EXTENSIONS.has(extensionOf(path))) {
    return true;
  }
  return path.split('/').includes('scripts');
}

export function fileKind(path: string): 'skill' | 'script' | 'reference' | 'asset' {
  if (path === 'SKILL.md' || path.endsWith('/SKILL.md')) {
    return 'skill';
  }
  if (isCompressedDataAsset(path) || isRecordedMediaAsset(path)) {
    return 'asset';
  }
  if (isScriptPath(path)) {
    return 'script';
  }
  return 'reference';
}

export function mimeFor(path: string): string {
  if (path.endsWith('.md')) {
    return 'text/markdown';
  }
  if (path.endsWith('.json')) {
    return 'application/json';
  }
  if (path.endsWith('.yml') || path.endsWith('.yaml')) {
    return 'text/yaml';
  }
  return 'text/plain';
}

/** Extension check only. The byte rules in `isBinaryBuffer` stay as they are. */
export function isBinaryExtension(path: string): boolean {
  return BINARY_EXTENSIONS.has(extensionOf(path));
}

export function isTextExtension(path: string): boolean {
  return TEXT_EXTENSIONS.has(extensionOf(path));
}

/** A zip export of the skill itself. Dropped, not scanned, not served. */
export function isPackagedSkillCopy(path: string): boolean {
  return extensionOf(path) === '.skill';
}

export function isBinaryBuffer(path: string, bytes: Buffer): boolean {
  if (isCompressedDataAsset(path) || isRecordedMediaAsset(path)) {
    return false;
  }
  if (isBinaryExtension(path)) {
    return true;
  }
  if (isTextExtension(path)) {
    return false;
  }
  return bytes.includes(0);
}

/**
 * Index adds do not store file bytes. Skip sidecar binaries and files over the
 * cap instead of downloading them. `SKILL.md` is always fetched unless it is
 * itself over the cap. This does not change what `isBinaryBuffer` rejects.
 */
export function includeSkillBundleFile(input: {
  path: string;
  size: number;
  skillMd: boolean;
  hostContent: boolean;
}): boolean {
  if (isPackagedSkillCopy(input.path)) {
    return false;
  }
  if (input.skillMd) {
    return oversizeReason(input.path, input.size, true) === null;
  }
  if (!input.hostContent && !isTextExtension(input.path)) {
    return false;
  }
  const cap = input.hostContent ? SKILL_FILE_MAX_BYTES : SKILL_SIDECAR_MAX_BYTES;
  if (input.size > cap) {
    return false;
  }
  if (!input.hostContent && isBinaryExtension(input.path)) {
    return false;
  }
  return true;
}

export interface ScannableFile {
  path: string;
  bytes: Buffer;
}

const ASSIGNED_KEY =
  /(?:api[_-]?key|secret|token|password)\s*[:=]\s*(['"])([A-Za-z0-9_+/=-]{16,})\1/gi;

/**
 * Documentation samples and public client keys. Live prefixes and other
 * assignments still block.
 */
export function isPlaceholderSecret(value: string): boolean {
  const trimmed = value.trim();
  if (/^<[^>\n]+>$/.test(trimmed)) {
    return true;
  }
  if (/your[-_]/i.test(trimmed) || trimmed.includes('YOUR_')) {
    return true;
  }
  if (/example/i.test(trimmed)) {
    return true;
  }
  if (/^__usage_/i.test(trimmed)) {
    return true;
  }
  if (/^phc_[A-Za-z0-9]{8,}$/.test(trimmed)) {
    return true;
  }
  if (/^[A-Z][A-Z0-9_]{2,}$/.test(trimmed)) {
    return true;
  }
  if (/^(?:secure(?:password|secret|token)|newSecret|meeting[-_])/i.test(trimmed)) {
    return true;
  }
  const letters = trimmed.replace(/[^A-Za-z]/g, '');
  return letters.length >= 3 && /^x+$/i.test(letters);
}

function secretRuleMatches(rule: { code: string; pattern: RegExp }, text: string): boolean {
  if (rule.code !== 'secret:assigned_key') {
    return rule.pattern.test(text);
  }
  const pattern = new RegExp(ASSIGNED_KEY.source, ASSIGNED_KEY.flags);
  for (const match of text.matchAll(pattern)) {
    const value = match[2] ?? '';
    if (!isPlaceholderSecret(value)) {
      return true;
    }
  }
  return false;
}

function closedFenceRanges(text: string): Array<[number, number]> {
  const marks: number[] = [];
  for (const match of text.matchAll(/^[ \t]*(?:```|~~~)/gm)) {
    if (match.index !== undefined) {
      marks.push(match.index);
    }
  }
  const ranges: Array<[number, number]> = [];
  for (let index = 0; index + 1 < marks.length; index += 2) {
    const start = marks[index];
    const end = marks[index + 1];
    if (start !== undefined && end !== undefined) {
      ranges.push([start, end]);
    }
  }
  return ranges;
}

function insideClosedQuotes(line: string, start: number, end: number): boolean {
  for (const quote of ['"', "'", '`'] as const) {
    let cursor = 0;
    while (cursor < line.length) {
      const open = line.indexOf(quote, cursor);
      if (open < 0) {
        break;
      }
      const close = line.indexOf(quote, open + 1);
      if (close < 0) {
        break;
      }
      if (start >= open && end <= close) {
        return true;
      }
      cursor = close + 1;
    }
  }
  return false;
}

function isJsonOrTestFixture(path: string): boolean {
  const extension = extensionOf(path);
  if (extension === '.json' || extension === '.jsonl') {
    return true;
  }
  const base = path.split('/').pop() ?? path;
  return (
    /(?:^|\/)(?:fixtures?|__fixtures__|tests?|__tests__)(?:\/|$)/i.test(path) ||
    /payload/i.test(base)
  );
}

/**
 * True when a list or table item sits under a detection / review / vetting heading, or
 * follows a lead-in line ("Grep the docs for:") in the same block. Only list and table
 * items qualify, so a prose instruction under a "Review" heading still blocks.
 */
function underDetectionContext(text: string, lineStart: number, line: string): boolean {
  if (!LIST_OR_TABLE_ITEM.test(line)) {
    return false;
  }
  const before = text.slice(0, lineStart).split('\n');
  // The last element is the empty remainder after the final newline.
  before.pop();
  let leadInChecked = false;
  for (let i = before.length - 1; i >= 0; i -= 1) {
    const previous = before[i] ?? '';
    const heading = HEADING.exec(previous);
    if (heading) {
      return DETECTION_CONTEXT.test(heading[1] ?? '');
    }
    if (!previous.trim() || LIST_OR_TABLE_ITEM.test(previous) || /^\s{2,}\S/.test(previous)) {
      continue;
    }
    // The nearest paragraph line above the list may introduce it ("Check the files for:").
    if (!leadInChecked) {
      leadInChecked = true;
      if (/:\s*$/.test(previous) && DETECTION_CONTEXT.test(previous)) {
        return true;
      }
    }
  }
  return false;
}

function lineOf(text: string, index: number): { line: string; offset: number } {
  const start = text.lastIndexOf('\n', Math.max(0, index - 1)) + 1;
  const next = text.indexOf('\n', index);
  const end = next < 0 ? text.length : next;
  return { line: text.slice(start, end), offset: index - start };
}

/**
 * A negated line, a closed quote, a closed fence, a JSON/test fixture, a "grep for" /
 * "check for" lead on the line, or a list item under a detection / review / vetting /
 * audit heading records the match. An uncontexted match still blocks. An unclosed fence or
 * quote does not hide the rest of the file.
 */
function injectionIsRecorded(
  path: string,
  text: string,
  index: number,
  length: number,
): { recorded: boolean; context: string } {
  const { line, offset } = lineOf(text, index);
  const context = line.trim().replace(/\s+/g, ' ').slice(0, 160);
  if (isJsonOrTestFixture(path)) {
    return { recorded: true, context };
  }
  if (closedFenceRanges(text).some(([start, end]) => index >= start && index < end)) {
    return { recorded: true, context };
  }
  if (NEGATED_LINE.test(line)) {
    return { recorded: true, context };
  }
  if (insideClosedQuotes(line, offset, offset + length)) {
    return { recorded: true, context };
  }
  if (DETECTION_LEAD.test(line.slice(0, offset))) {
    return { recorded: true, context };
  }
  if (underDetectionContext(text, index - offset, line)) {
    return { recorded: true, context };
  }
  return { recorded: false, context };
}

export function scanSkillFiles(files: readonly ScannableFile[]): ScanReport {
  const findings: ScanFinding[] = [];
  let containsScripts = false;
  let total = 0;
  for (const file of files) {
    if (isCatalogueIcon(file.path)) {
      continue;
    }
    if (isCompressedDataAsset(file.path) || isRecordedMediaAsset(file.path)) {
      total += file.bytes.byteLength;
      if (file.bytes.byteLength > SKILL_FILE_MAX_BYTES) {
        findings.push({ code: 'oversize:file', path: file.path });
      }
      continue;
    }
    total += file.bytes.byteLength;
    const skillMd = file.path === 'SKILL.md' || file.path.endsWith('/SKILL.md');
    if (skillMd && file.bytes.byteLength > SKILL_MD_MAX_BYTES) {
      findings.push({ code: 'oversize:skill_md', path: file.path });
    } else if (file.bytes.byteLength > SKILL_FILE_MAX_BYTES) {
      findings.push({ code: 'oversize:file', path: file.path });
    }
    if (isBinaryBuffer(file.path, file.bytes)) {
      findings.push({ code: 'binary', path: file.path });
      continue;
    }
    if (isScriptPath(file.path) && !skillMd) {
      containsScripts = true;
    }
    const text = file.bytes.toString('utf8');
    for (const rule of SECRET_RULES) {
      if (secretRuleMatches(rule, text)) {
        findings.push({ code: rule.code, path: file.path });
      }
    }
    for (const rule of INJECTION_RULES) {
      const pattern = new RegExp(rule.pattern.source, `${rule.pattern.flags}g`);
      for (const match of text.matchAll(pattern)) {
        if (match.index === undefined) {
          continue;
        }
        const hit = injectionIsRecorded(file.path, text, match.index, match[0].length);
        if (hit.recorded) {
          findings.push({
            code: rule.code,
            path: file.path,
            blocking: false,
            context: hit.context,
          });
          continue;
        }
        findings.push({ code: rule.code, path: file.path });
      }
    }
    if (isScriptPath(file.path)) {
      for (const rule of NETWORK_RULES) {
        if (rule.pattern.test(text)) {
          findings.push({ code: rule.code, path: file.path });
        }
      }
    }
  }
  if (total > SKILL_BUNDLE_MAX_BYTES) {
    findings.push({ code: 'oversize:bundle', path: 'SKILL.md' });
  }
  const blocking = findings.filter(
    (finding) =>
      finding.blocking !== false &&
      !finding.code.startsWith('script:') &&
      !finding.code.startsWith('network:'),
  );
  const first = blocking[0];
  return {
    ok: blocking.length === 0,
    containsScripts,
    findings,
    rejectReason: first ? `${first.code}:${first.path}` : null,
  };
}

export function oversizeReason(path: string, size: number, skillMd: boolean): string | null {
  if (skillMd && size > SKILL_MD_MAX_BYTES) {
    return `oversize:skill_md:${path}`;
  }
  if (size > SKILL_FILE_MAX_BYTES) {
    return `oversize:file:${path}`;
  }
  return null;
}
