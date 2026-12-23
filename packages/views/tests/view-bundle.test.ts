import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  SPRINT_BOARD_VIEW_HTML,
  SPRINT_BOARD_VIEW_META,
  SPRINT_BOARD_VIEW_MIME_TYPE,
  SPRINT_BOARD_VIEW_RESOURCE,
  SPRINT_BOARD_VIEW_URI,
  sprintBoardViewContents,
} from '../src/index.js';
import { fullView } from './fixtures.js';

const html = SPRINT_BOARD_VIEW_HTML;

/**
 * The document with the text of its inlined script and stylesheet taken out.
 * Script text ends at the first `</script`, so one closing tag means one
 * script element, whatever tag-like strings its code holds.
 */
const markup = html
  .replace(/(<script\b[^>]*>)[\s\S]*(<\/script>)/i, '$1$2')
  .replace(/(<style\b[^>]*>)[\s\S]*(<\/style>)/i, '$1$2');

/** Every opening tag of one kind in the markup, with its attributes as written. */
function tags(name: string): string[] {
  return markup.match(new RegExp(`<${name}\\b[^>]*>`, 'gi')) ?? [];
}

describe('sprint board View resource', () => {
  it('has the versioned ui:// URI and the MCP Apps MIME type', () => {
    expect(SPRINT_BOARD_VIEW_URI).toBe('ui://unisoul/sprint-board-v1.html');
    expect(SPRINT_BOARD_VIEW_MIME_TYPE).toBe('text/html;profile=mcp-app');
  });

  it('asks for the strict default CSP: no external domains', () => {
    expect(SPRINT_BOARD_VIEW_META).toEqual({
      ui: {
        csp: { connectDomains: [], resourceDomains: [], frameDomains: [] },
        prefersBorder: true,
      },
    });
    expect(JSON.stringify(SPRINT_BOARD_VIEW_META)).not.toMatch(/https?:|wss?:/);
  });

  it('describes itself for resources/list and resources/read', () => {
    expect(SPRINT_BOARD_VIEW_RESOURCE).toMatchObject({
      uri: SPRINT_BOARD_VIEW_URI,
      mimeType: SPRINT_BOARD_VIEW_MIME_TYPE,
      _meta: SPRINT_BOARD_VIEW_META,
    });
    expect(sprintBoardViewContents()).toEqual({
      uri: SPRINT_BOARD_VIEW_URI,
      mimeType: SPRINT_BOARD_VIEW_MIME_TYPE,
      text: html,
      _meta: SPRINT_BOARD_VIEW_META,
    });
  });
});

describe('sprint board View bundle', () => {
  it('is one HTML document', () => {
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html.trimEnd().endsWith('</html>')).toBe(true);
    expect(html.match(/<html\b/g)).toHaveLength(1);
    expect(html).toContain('<div id="root"></div>');
  });

  it('inlines its one script and one stylesheet', () => {
    expect(tags('script')).toEqual(['<script type="module">']);
    expect(html.match(/<\/script>/gi)).toHaveLength(1);
    expect(tags('style')).toEqual(['<style>']);
    expect(html.match(/<\/style>/gi)).toHaveLength(1);
    expect(html).toContain('.usb{');
  });

  it('loads no other file: no src, no link, no frame, no base', () => {
    for (const name of ['link', 'img', 'iframe', 'frame', 'object', 'embed', 'base', 'source']) {
      expect(tags(name), name).toEqual([]);
    }
    // The markup around the inlined script and stylesheet has no src or href.
    expect(markup).not.toMatch(/\b(src|href|action|srcset)\s*=/i);
    expect(markup).not.toMatch(/https?:|\/\//);
    expect(tags('meta').join('')).not.toMatch(/http-equiv|refresh/i);
  });

  it('makes no request of its own and pulls in no remote code, styles or fonts', () => {
    expect(html).not.toMatch(/@import|@font-face/i);
    expect(html).not.toMatch(/url\(\s*["']?(https?:)?\/\//i);
    expect(html).not.toMatch(/\bimport\s*\(\s*["'`]https?:/);
    expect(html).not.toMatch(/\bfrom\s*["']https?:/);
    expect(html).not.toMatch(/importScripts|new Worker\(|sourceMappingURL/);
    // The View's own code calls neither fetch nor XMLHttpRequest, and opens no socket.
    const source = ['app.tsx', 'controller.ts', 'main.tsx', 'mcp-app-host.tsx']
      .map((file) =>
        readFileSync(new URL(`../src/adapters/mcp-app/${file}`, import.meta.url), 'utf8'),
      )
      .join('\n');
    expect(source).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon/);
  });

  it('holds no board data, secrets or tokens', () => {
    const view = fullView();
    const data = [
      view.asOf,
      view.sprint?.id,
      view.sprint?.name,
      view.sprint?.goal,
      ...view.columns.flatMap((column) => column.tasks.flatMap((task) => [task.ref, task.title])),
    ];
    for (const value of data) expect(html, String(value)).not.toContain(String(value));
    expect(html).not.toContain('"schemaVersion"');
    expect(html).not.toContain('structuredContent":');
    expect(html).not.toMatch(/Bearer\s+[\w-]{8,}|eyJ[\w-]{10,}\.[\w-]{10,}\.|sk-[A-Za-z0-9]{16,}/);
    expect(html).not.toMatch(/api[_-]?key\s*[:=]\s*["'][^"']+["']/i);
  });

  it('is built for production and stays a sensible size', () => {
    expect(html).not.toContain('react-dom.development');
    expect(Buffer.byteLength(html)).toBeLessThan(600 * 1024);
  });
});
