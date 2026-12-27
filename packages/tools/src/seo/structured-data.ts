import { attr } from './html.js';
import { isHttpUrl, parsePage, tags, type PageContent, type ParsedPage } from './page.js';
import { sample, Scorecard, type Analysis } from './scorecard.js';

type Json = Record<string, unknown>;

export type SchemaKind =
  'Organization' | 'WebSite' | 'Article' | 'FAQPage' | 'Product' | 'BreadcrumbList' | 'Person';

/** Common schema.org subtypes, so a BlogPosting is checked as an Article. */
const KINDS: Readonly<Record<string, SchemaKind>> = {
  Organization: 'Organization',
  Corporation: 'Organization',
  EducationalOrganization: 'Organization',
  GovernmentOrganization: 'Organization',
  LocalBusiness: 'Organization',
  MedicalOrganization: 'Organization',
  NGO: 'Organization',
  NewsMediaOrganization: 'Organization',
  OnlineBusiness: 'Organization',
  OnlineStore: 'Organization',
  ProfessionalService: 'Organization',
  Restaurant: 'Organization',
  Store: 'Organization',
  WebSite: 'WebSite',
  Article: 'Article',
  BlogPosting: 'Article',
  NewsArticle: 'Article',
  Report: 'Article',
  ScholarlyArticle: 'Article',
  TechArticle: 'Article',
  FAQPage: 'FAQPage',
  Product: 'Product',
  ProductGroup: 'Product',
  BreadcrumbList: 'BreadcrumbList',
  Person: 'Person',
};

const REQUIRED: Readonly<Record<SchemaKind, readonly string[]>> = {
  Organization: ['name', 'url'],
  WebSite: ['name', 'url'],
  Article: ['headline', 'author', 'datePublished'],
  FAQPage: ['mainEntity'],
  Product: ['name'],
  BreadcrumbList: ['itemListElement'],
  Person: ['name'],
};

const RECOMMENDED: Readonly<Record<SchemaKind, readonly string[]>> = {
  Organization: ['logo', 'description', 'sameAs'],
  WebSite: ['publisher', 'description'],
  Article: ['image', 'dateModified', 'publisher'],
  FAQPage: [],
  Product: ['image', 'description', 'brand'],
  BreadcrumbList: [],
  Person: ['url', 'jobTitle', 'sameAs'],
};

export interface JsonLdBlocks {
  nodes: { node: Json; topLevel: boolean }[];
  blocks: number;
  /** 1-based positions of blocks that are not valid JSON, with the start of their text. */
  errors: { block: number; excerpt: string }[];
  missingContext: number;
}

const isObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const list = (v: unknown): unknown[] =>
  Array.isArray(v) ? v : v === undefined || v === null ? [] : [v];
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

function hasSchemaContext(value: Json): boolean {
  return list(value['@context']).some(
    (c) =>
      (typeof c === 'string' && /^https?:\/\/(www\.)?schema\.org\/?/i.test(c)) ||
      (isObject(c) && /schema\.org/i.test(String(c['@vocab'] ?? ''))),
  );
}

/** Reads every JSON-LD block, including arrays, `@graph` and typed objects nested in others. */
export function extractJsonLd(page: ParsedPage): JsonLdBlocks {
  const result: JsonLdBlocks = { nodes: [], blocks: 0, errors: [], missingContext: 0 };
  for (const script of tags(page, 'script')) {
    const type = (attr(script, 'type') ?? '').split(';')[0]?.trim().toLowerCase();
    if (type !== 'application/ld+json') continue;
    result.blocks += 1;
    const text = script.childNodes.map((n) => ('value' in n ? n.value : '')).join('');
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      const excerpt = text.replace(/\s+/g, ' ').trim().slice(0, 80) || '(empty)';
      result.errors.push({ block: result.blocks, excerpt });
      continue;
    }
    const roots = list(parsed).filter(isObject);
    if (roots.some((r) => !hasSchemaContext(r))) result.missingContext += 1;
    const stack: { value: unknown; topLevel: boolean }[] = [...roots]
      .reverse()
      .map((value) => ({ value, topLevel: true }));
    for (let item = stack.pop(); item; item = stack.pop()) {
      const { value, topLevel } = item;
      if (Array.isArray(value)) {
        for (let i = value.length - 1; i >= 0; i -= 1) stack.push({ value: value[i], topLevel });
      } else if (isObject(value)) {
        if (value['@type'] !== undefined) result.nodes.push({ node: value, topLevel });
        for (const [key, child] of Object.entries(value).reverse()) {
          if (typeof child === 'object' && child !== null && key !== '@context') {
            stack.push({ value: child, topLevel: key === '@graph' && topLevel });
          }
        }
      }
    }
  }
  return result;
}

export function schemaTypes(node: Json): string[] {
  return list(node['@type'])
    .filter(isText)
    .map((t) => t.trim().replace(/^(https?:\/\/(www\.)?schema\.org\/|schema:)/i, ''));
}

export function schemaKinds(node: Json): SchemaKind[] {
  const kinds = schemaTypes(node).flatMap((t) => (Object.hasOwn(KINDS, t) ? [KINDS[t]!] : []));
  return [...new Set(kinds)];
}

/** An ISO 8601 date or date-time that exists on the calendar. */
export function isIsoDate(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const m =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:Z|[+-]\d{2}:?\d{2})?)?$/i.exec(
      value.trim(),
    );
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function present(value: unknown): boolean {
  return list(value).some(
    (v) => isText(v) || typeof v === 'number' || (isObject(v) && Object.keys(v).length > 0),
  );
}

type Resolve = (value: unknown) => unknown;

/** A name as text, or on an object, following an `@id` reference to another node. */
function named(value: unknown, resolve: Resolve): boolean {
  return list(value).some((v) => {
    const target = resolve(v);
    return isText(target) || (isObject(target) && present(target['name']));
  });
}

/** What stops search engines from using this node. */
function requiredProblems(node: Json, kind: SchemaKind, resolve: Resolve): string[] {
  const problems = REQUIRED[kind]
    .filter((key) => !present(node[key]))
    .map((key) => `${key} is missing`);
  const urls = (key: string) => {
    for (const value of list(node[key])) {
      if (typeof value === 'string' && !isHttpUrl(value)) problems.push(`${key} is not a full URL`);
    }
  };
  if (kind === 'Organization' || kind === 'WebSite' || kind === 'Person') urls('url');
  for (const value of list(node['sameAs'])) {
    if (typeof value !== 'string' || !isHttpUrl(value)) {
      problems.push('sameAs has a value that is not a full URL');
      break;
    }
  }
  if (kind === 'Article') {
    for (const key of ['datePublished', 'dateModified']) {
      if (present(node[key]) && !list(node[key]).every(isIsoDate)) {
        problems.push(`${key} is not an ISO 8601 date`);
      }
    }
    if (present(node['author']) && !named(node['author'], resolve))
      problems.push('author has no name');
  }
  if (kind === 'FAQPage' && present(node['mainEntity'])) {
    const questions = list(node['mainEntity']).map(resolve);
    const complete = questions.every(
      (q) =>
        isObject(q) &&
        schemaTypes(q).includes('Question') &&
        present(q['name']) &&
        list(q['acceptedAnswer'])
          .map(resolve)
          .some((a) => isObject(a) && present(a['text'])),
    );
    if (!complete) problems.push('a question has no name or no acceptedAnswer.text');
  }
  if (kind === 'Product') {
    if (!['offers', 'review', 'aggregateRating'].some((key) => present(node[key]))) {
      problems.push('offers, review or aggregateRating is missing');
    }
    for (const offer of list(node['offers']).map(resolve)) {
      if (!isObject(offer)) continue;
      const spec = list(offer['priceSpecification']).find(isObject);
      const priced = [offer, spec].some(
        (o) => o && (present(o['price']) || present(o['lowPrice'])),
      );
      const currency = [offer, spec].some((o) => o && present(o['priceCurrency']));
      if (!priced || !currency) {
        problems.push('an offer has no price or priceCurrency');
        break;
      }
    }
  }
  if (kind === 'BreadcrumbList' && present(node['itemListElement'])) {
    const items = list(node['itemListElement']).map(resolve);
    items.forEach((item, i) => {
      if (!isObject(item)) return;
      const target = resolve(item['item']);
      const last = i === items.length - 1;
      if (!present(item['position'])) problems.push(`item ${i + 1} has no position`);
      if (!present(item['name']) && !(isObject(target) && present(target['name']))) {
        problems.push(`item ${i + 1} has no name`);
      }
      if (!last && !present(item['item'])) problems.push(`item ${i + 1} has no item URL`);
    });
  }
  return [...new Set(problems)];
}

export interface StructuredDataData {
  json_ld_blocks: number;
  invalid_blocks: number;
  /** Every schema.org type found in JSON-LD, with how often it appears. */
  types: Record<string, number>;
  entities: {
    type: string;
    name: string | null;
    problems: string[];
    missing_recommended: string[];
  }[];
  same_as: string[];
  microdata_types: string[];
}

/** JSON-LD validity and completeness for the types search and answer engines use most. */
export function analyzeStructuredData(content: PageContent): Analysis<StructuredDataData> {
  const page = parsePage(content);
  const card = new Scorecard();
  const { nodes, blocks, errors, missingContext } = extractJsonLd(page);

  const byId = new Map<string, Json>();
  for (const { node } of nodes) {
    const id = node['@id'];
    if (isText(id) && !byId.has(id)) byId.set(id, node);
  }
  const resolve: Resolve = (value) => {
    if (!isObject(value) || !isText(value['@id']) || value['@type'] !== undefined) return value;
    return byId.get(value['@id']) ?? value;
  };

  const microdata = [
    ...new Set(
      page.all
        .filter((e) => attr(e, 'itemscope') !== undefined)
        .flatMap((e) => (attr(e, 'itemtype') ?? '').split(/\s+/))
        .map((t) => t.replace(/^https?:\/\/(www\.)?schema\.org\//i, ''))
        .filter(Boolean),
    ),
  ];
  const types: Record<string, number> = {};
  for (const type of nodes.flatMap(({ node }) => schemaTypes(node))) {
    types[type] = (Object.hasOwn(types, type) ? types[type]! : 0) + 1;
  }
  const entities = nodes.flatMap(({ node, topLevel }) =>
    schemaKinds(node)
      // Nested people and publishers are usually short references, so they may leave out url.
      .map((kind) => ({
        kind,
        topLevel,
        node,
        problems: requiredProblems(node, kind, resolve).filter(
          (p) => topLevel || p !== 'url is missing',
        ),
        recommended: topLevel ? RECOMMENDED[kind].filter((key) => !present(node[key])) : [],
      })),
  );

  card.check('present', 'Structured data present', 30, [
    nodes.length === 0 && {
      id: microdata.length > 0 ? 'only_microdata' : 'no_structured_data',
      severity: microdata.length > 0 ? 'medium' : 'high',
      loss: microdata.length > 0 ? 0.5 : 1,
      title:
        microdata.length > 0
          ? 'Only microdata, no JSON-LD'
          : errors.length > 0
            ? 'No usable structured data'
            : 'No structured data',
      detail:
        microdata.length > 0
          ? 'Microdata works, but it is harder to keep complete, and this audit only validates JSON-LD.'
          : 'Search and answer engines have to work out who you are and what the page is from text alone.',
      fix: 'Add a JSON-LD block in a <script type="application/ld+json"> that describes the page and its publisher.',
      evidence: sample(microdata),
    },
  ]);

  if (blocks === 0) card.notApplicable('valid_json', 'JSON-LD parses', 20);
  else {
    card.check('valid_json', 'JSON-LD parses', 20, [
      errors.length > 0 && {
        id: 'json_ld_invalid',
        severity: 'critical',
        loss: errors.length / blocks,
        title: `${errors.length} of ${blocks} JSON-LD blocks are not valid JSON`,
        detail: 'Search engines ignore a block they cannot parse.',
        fix: 'Correct the JSON. Common causes are trailing commas, unescaped quotes and HTML comments.',
        evidence: sample(errors.map((e) => `block ${e.block}: ${e.excerpt}`)),
      },
    ]);
  }

  if (nodes.length === 0) card.notApplicable('context', 'schema.org context', 5);
  else {
    card.check('context', 'schema.org context', 5, [
      missingContext > 0 && {
        id: 'context_missing',
        severity: 'high',
        loss: 1,
        title: 'A JSON-LD block has no schema.org context',
        detail: 'Without it, the types and properties have no defined meaning.',
        fix: 'Add "@context": "https://schema.org" to each block.',
      },
    ]);
  }

  const identities = entities.filter((e) => e.kind === 'Organization' || e.kind === 'Person');
  card.check('identity', 'Organization or Person', 15, [
    identities.length === 0 && {
      id: 'identity_missing',
      severity: 'medium',
      loss: 1,
      title: 'No Organization or Person in JSON-LD',
      detail: 'Answer engines use it to connect the page to a known source.',
      fix: 'Add an Organization (or a Person for a personal site) with name, url, logo and sameAs.',
    },
  ]);
  const sameAs = [
    ...new Set(identities.flatMap((e) => list(e.node['sameAs'])).filter(isText)),
  ].filter(isHttpUrl);
  card.check('same_as', 'sameAs profiles', 10, [
    sameAs.length === 0 && {
      id: 'same_as_missing',
      severity: 'medium',
      loss: 1,
      title: 'No sameAs links',
      detail:
        'sameAs ties your site to its profiles elsewhere, so engines know they are the same entity.',
      fix: 'Add sameAs to your Organization or Person with full URLs of official profiles, such as LinkedIn, GitHub or Wikipedia.',
    },
  ]);

  if (entities.length === 0) {
    card.notApplicable('required_properties', 'Required properties', 25);
    card.notApplicable('recommended_properties', 'Recommended properties', 10);
  } else {
    const faulty = [...new Set(entities.map((e) => e.kind))]
      .map((kind) => ({
        kind,
        group: entities.filter((e) => e.kind === kind && e.problems.length > 0),
      }))
      .filter(({ group }) => group.length > 0);
    card.check(
      'required_properties',
      'Required properties',
      25,
      faulty.map(({ kind, group }) => ({
        id: `${kind.toLowerCase()}_incomplete`,
        severity: 'high',
        loss: group.length / entities.length,
        title: `${kind} data has problems`,
        detail: `${group.length} ${kind} item${group.length === 1 ? ' is' : 's are'} missing required properties or have wrong values.`,
        fix: `Correct these properties on ${kind}: ${sample([...new Set(group.flatMap((e) => e.problems))]).join('; ')}.`,
        evidence: sample(
          group.map(
            (e) => `${isText(e.node['name']) ? e.node['name'] : kind}: ${e.problems.join(', ')}`,
          ),
        ),
      })),
    );
    const possible = entities
      .filter((e) => e.topLevel)
      .reduce((sum, e) => sum + RECOMMENDED[e.kind].length, 0);
    const missing = entities.flatMap((e) => e.recommended.map((key) => `${e.kind}.${key}`));
    if (possible === 0) card.notApplicable('recommended_properties', 'Recommended properties', 10);
    else {
      card.check('recommended_properties', 'Recommended properties', 10, [
        missing.length > 0 && {
          id: 'recommended_missing',
          severity: 'low',
          loss: missing.length / possible,
          title: 'Recommended properties are missing',
          detail: 'They are optional, but they make richer results and clearer answers possible.',
          fix: `Add ${sample([...new Set(missing)], 8).join(', ')}.`,
        },
      ]);
    }
  }

  return card.finish({
    json_ld_blocks: blocks,
    invalid_blocks: errors.length,
    types,
    entities: entities.slice(0, 100).map((e) => ({
      type: e.kind,
      name: [e.node['name'], e.node['headline']].find(isText) ?? null,
      problems: e.problems,
      missing_recommended: [...e.recommended],
    })),
    same_as: sameAs.slice(0, 50),
    microdata_types: microdata.slice(0, 50),
  });
}

/** Author name and valid dates found anywhere in JSON-LD. */
export function jsonLdSignals(page: ParsedPage): { author: string | null; dates: string[] } {
  const { nodes } = extractJsonLd(page);
  let author: string | null = null;
  const dates: string[] = [];
  for (const { node } of nodes) {
    for (const value of list(node['author'])) {
      const name = isObject(value) ? value['name'] : value;
      if (author === null && isText(name)) author = name.trim();
      // An @id reference: find the node it names.
      if (author === null && isObject(value) && isText(value['@id'])) {
        const target = nodes.find((n) => n.node['@id'] === value['@id'] && isText(n.node['name']));
        if (target) author = String(target.node['name']).trim();
      }
    }
    for (const key of ['datePublished', 'dateModified']) {
      for (const value of list(node[key])) if (isIsoDate(value)) dates.push(String(value));
    }
  }
  return { author, dates };
}
