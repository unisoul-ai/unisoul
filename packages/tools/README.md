# @unisoul-ai/tools

Unisoul Core Tools: a declarative tool catalog, an SSRF-safe fetcher and six free SEO and AEO (answer engine optimization) tools. They run on your own machine and need no account.

> Not on npm yet. The package is private until its first release.

Node.js 22.16 or later. ESM only. Licensed under Apache-2.0.

## Run a tool

```ts
import { inspectTool, runToolLocal, searchTools } from '@unisoul-ai/tools';

searchTools('broken links'); // [{ id: 'link_health_check', ... }]
inspectTool('seo_page_audit').tool.input_schema;

const report = await runToolLocal('seo_site_snapshot', { url: 'https://www.example.com' });
report.score; // 0-100
report.findings; // ranked by impact, each with a severity and a fix
report.data.share; // { headline, grade, score, text }
```

| Tool                    | What it checks                                                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `seo_page_audit`        | Status, redirects, indexability, title, description, canonical, Open Graph and Twitter tags, headings, image alt text, hreflang |
| `aeo_crawler_access`    | robots.txt rules for nine AI crawlers, CDN or firewall blocks, sitemap lines, llms.txt                                          |
| `structured_data_check` | JSON-LD syntax, and Organization, WebSite, Article, FAQPage, Product, BreadcrumbList and Person properties                      |
| `aeo_content_readiness` | Readable without JavaScript, answer-first introduction, question headings, lists and tables, dates, author, word count          |
| `link_health_check`     | Broken links, redirect chains, internal nofollow. At most 50 links per run                                                      |
| `seo_site_snapshot`     | All of the above on up to 10 pages from the sitemap, as one report with a shareable score                                       |

`runToolLocal` throws `ToolInputError` for bad input and `FetchError` when the target cannot be fetched. Both have a stable `code`.

## Scoring

Each tool runs weighted checks. The score is the weight earned divided by the weight of the checks that apply to the page. A finding's `impact` is the number of points it costs. Some problems cap the score because nothing else can make up for them, such as a `noindex` page or content that needs JavaScript. The same fetched content always gives the same score.

The snapshot score weighs crawler access 25, content readiness 25, structured data 20, page audit 20 and links 10. It is then capped by the share of pages engines can use, and at 30 when no AI search crawler gets in.

## Analyze content you already have

The analyzers in `@unisoul-ai/tools/seo` are pure functions. They never touch the network.

```ts
import { analyzeSeoPage } from '@unisoul-ai/tools/seo';

const { score, findings } = analyzeSeoPage({
  url: 'https://www.example.com/',
  status: 200,
  headers: { 'content-type': ['text/html'] },
  html,
});
```

## Fetching

`createNodeFetcher()` is the default fetcher. It is meant to be safe with URLs from people you don't trust:

- HTTPS on port 443 only, with no user name or password in the URL.
- Private, loopback, link-local, CGNAT, unique-local, cloud metadata and other reserved addresses are blocked, for IPv4 and IPv6, including IPv4 addresses inside IPv6 ones.
- Each host is resolved once per hop. If any of its addresses is blocked, the request is refused. The connection goes only to the checked addresses, so DNS rebinding cannot change the target.
- Redirects are followed one at a time, at most 5, and every hop goes through the same checks.
- Bodies are cut at 2 MiB after decompression. One hop may take 10 seconds, and a whole chain 20.

It connects directly and ignores proxy settings. Requests identify themselves as `UnisoulToolsBot (+https://www.unisoul.ai)`. `aeo_crawler_access` and `seo_site_snapshot` also request one page with the user agents of a browser and eight AI crawlers, because comparing the answers is how they find firewall rules.

Pass your own `Fetcher` to change any of this or to work offline:

```ts
await runToolLocal('seo_page_audit', { url }, { fetcher: { fetch: async (request) => response } });
```

## Hosted client

`@unisoul-ai/tools/client` calls the hosted Tools API with a Unisoul API key. The hosted API is still being built, so its request and response types may change before the first release.

```ts
import { createToolsClient, ToolsRateLimitError } from '@unisoul-ai/tools/client';

const client = createToolsClient({ apiKey: process.env.UNISOUL_API_KEY! });
const { results } = await client.search({ query: 'broken links' });
const { tool } = await client.inspect({ tool_id: results[0].id });
const { result } = await client.run({ tool_id: tool.id, input: tool.example.input });
const { runs, run_limit } = await client.usage();
```

| Method    | Request                  | Response                                                 |
| --------- | ------------------------ | -------------------------------------------------------- |
| `search`  | `POST /v1/tools/search`  | `{ results }`, as `searchTools` returns them             |
| `inspect` | `POST /v1/tools/inspect` | `{ tool }`, a `ToolDefinition`                           |
| `run`     | `POST /v1/tools/run`     | `{ run_id?, result }`, a `ToolRunResult` for audits      |
| `usage`   | `GET /v1/tools/usage`    | `{ period_start, period_end, runs, run_limit, by_tool }` |

`usage` is a GET because it only reads and takes no input. Options: `apiKey`, `baseUrl` (default `DEFAULT_TOOLS_API_URL`, `https://api.unisoul.ai`), `fetch` and `userAgent`. The base URL must use https, except on localhost. Redirects are refused and nothing is retried.

Errors extend `ToolsApiError` (`status`, `code`, `details`, `requestId`) and never contain the API key:

| Error                 | When                                                                                            |
| --------------------- | ----------------------------------------------------------------------------------------------- |
| `ToolsAuthError`      | 401, or a key that is empty or malformed                                                        |
| `ToolsForbiddenError` | 403                                                                                             |
| `ToolsRateLimitError` | 429. `rateLimit` has `retry_after_seconds`, `limit`, `remaining`, `reset` and the raw `headers` |
| `ToolsNetworkError`   | No response (`network_error`), or cancelled (`aborted`)                                         |

`createToolsAccess({ ...resolveToolsSettings(process.env), local })` picks the mode the way the CLI and the MCP server do: hosted when `UNISOUL_API_KEY` is set and `local` is not, otherwise the free local tools. Every answer has `mode: 'local' | 'hosted'`. Running anything other than a free local tool in local mode throws `ToolsKeyRequiredError`.

## Skill for Agents

[`skills/unisoul-tools/SKILL.md`](skills/unisoul-tools/SKILL.md) ships with the package. It teaches an Agent to search, inspect and run tools, what local and hosted mean, how to read scores and ranked fixes, and how to cite a result. Copy the folder to where your Agent reads skills, for example `.claude/skills/`.

## Catalog

A `ToolDefinition` is plain JSON: id, text, tags, version, input and output JSON Schemas, pricing and limits, an example, and whether it runs locally. `createToolRegistry(definitions)` accepts any definitions, and `searchTools`, `inspectTool` and `runToolLocal` take a `registry` option.
