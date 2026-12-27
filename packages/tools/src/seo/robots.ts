export interface RobotsRule {
  allow: boolean;
  path: string;
  line: number;
}

export interface RobotsGroup {
  agents: string[];
  rules: RobotsRule[];
}

export interface RobotsFile {
  groups: RobotsGroup[];
  sitemaps: string[];
  /** Lines that are not blank, a comment or `field: value`. */
  invalidLines: number[];
}

/** RFC 9309 requires reading at least 500 KiB; Google stops there. */
const MAX_LENGTH = 500 * 1024;

/** Parses robots.txt (RFC 9309). Unknown fields never end a group. */
export function parseRobots(text: string): RobotsFile {
  const file: RobotsFile = { groups: [], sitemaps: [], invalidLines: [] };
  let group: RobotsGroup | null = null;
  text
    .slice(0, MAX_LENGTH)
    .replace(/^\uFEFF/, '')
    .split(/\r\n|\r|\n/)
    .forEach((raw, index) => {
      const line = (raw.split('#')[0] ?? '').trim();
      if (!line) return;
      const colon = line.indexOf(':');
      if (colon < 1) {
        file.invalidLines.push(index + 1);
        return;
      }
      const field = line.slice(0, colon).trim().toLowerCase();
      const value = line.slice(colon + 1).trim();
      if (field === 'user-agent') {
        // Consecutive user-agent lines share the rules that follow them.
        if (!group || group.rules.length > 0) {
          group = { agents: [], rules: [] };
          file.groups.push(group);
        }
        group.agents.push(productToken(value));
      } else if (field === 'allow' || field === 'disallow') {
        // Rules before any user-agent line belong to nobody. An empty path still ends the
        // list of agents, and matches nothing.
        group?.rules.push({ allow: field === 'allow', path: value, line: index + 1 });
      } else if (field === 'sitemap' && value) {
        file.sitemaps.push(value);
      }
    });
  return file;
}

/** `GPTBot/1.2` and `gptbot` both name `gptbot`. */
function productToken(value: string): string {
  if (value.startsWith('*')) return '*';
  return (/^[a-z_-]+/i.exec(value)?.[0] ?? value).toLowerCase();
}

/** One spelling per path: escapes in upper case, and only where the character needs one. */
function normalizePath(path: string): string {
  return path
    .replace(/[^\x21-\x7e]+/g, (chars) =>
      [...Buffer.from(chars)].map((b) => `%${b.toString(16).padStart(2, '0')}`).join(''),
    )
    .replace(/%([0-9a-f]{2})/gi, (escape, hex: string) => {
      const char = String.fromCharCode(parseInt(hex, 16));
      return /[\w.~-]/.test(char) ? char : escape.toUpperCase();
    });
}

/** Matches from the start of the path. `*` is any run of characters; a final `$` is the end. */
export function robotsPathMatches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$');
  const parts = (anchored ? pattern.slice(0, -1) : pattern).split('*');
  const first = parts.shift() ?? '';
  if (!path.startsWith(first)) return false;
  if (parts.length === 0) return !anchored || path.length === first.length;
  let position = first.length;
  const last = parts.pop() ?? '';
  // Taking the earliest match for each middle part leaves the most room for the rest.
  for (const part of parts) {
    const at = path.indexOf(part, position);
    if (at < 0) return false;
    position = at + part.length;
  }
  return anchored
    ? path.length - last.length >= position && path.endsWith(last)
    : path.indexOf(last, position) >= 0;
}

export interface RobotsDecision {
  allowed: boolean;
  /** The group that applied: the crawler's own, the `*` group, or none. */
  group: 'specific' | 'wildcard' | 'none';
  rule: RobotsRule | null;
}

/**
 * Decides one crawler and URL. All groups naming the crawler are merged, and `*` applies only
 * when none do. The longest matching rule wins, and Allow wins a tie.
 */
export function robotsDecision(file: RobotsFile, crawler: string, url: URL): RobotsDecision {
  const token = productToken(crawler);
  const rulesFor = (agent: string) => file.groups.filter((g) => g.agents.includes(agent));
  const own = rulesFor(token);
  const groups = own.length > 0 ? own : rulesFor('*');
  const group = own.length > 0 ? 'specific' : groups.length > 0 ? 'wildcard' : 'none';
  if (url.pathname === '/robots.txt') return { allowed: true, group, rule: null };
  const path = normalizePath(url.pathname + url.search);
  let best: RobotsRule | null = null;
  let bestLength = -1;
  for (const rule of groups.flatMap((g) => g.rules)) {
    if (rule.path === '') continue;
    const pattern = normalizePath(rule.path);
    if (!robotsPathMatches(pattern, path)) continue;
    if (pattern.length > bestLength || (pattern.length === bestLength && rule.allow)) {
      best = rule;
      bestLength = pattern.length;
    }
  }
  return { allowed: best?.allow ?? true, group, rule: best };
}
