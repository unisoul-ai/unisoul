/**
 * Explore → Skills taxonomy. The database table is what Explore filters on.
 * This list is the classifier prompt and the label map. New buckets land in
 * an additive migration as well as here.
 *
 * Marketing, Productivity, Data & analytics, Agent Workflows, and DevOps are
 * the buckets the original ten do not cover. Finance and Trading are separate:
 * payments, accounting, and banking are Finance; brokerage, crypto, and
 * backtests are Trading. SEO is not marketing, Engineering is not DevOps, and
 * the injected "Using Unisoul" skill already uses Agent Workflows.
 * Business (strategy, operations, management) and Education (teaching,
 * learning, courses) arrived in migration 0089.
 */
export interface SkillDirectoryTaxonomyEntry {
  slug: string;
  name: string;
  sortOrder: number;
}

export const SKILL_DIRECTORY_TAXONOMY: readonly SkillDirectoryTaxonomyEntry[] = [
  { slug: 'writing', name: 'Writing', sortOrder: 10 },
  { slug: 'research', name: 'Research', sortOrder: 20 },
  { slug: 'sales-outreach', name: 'Sales & outreach', sortOrder: 30 },
  { slug: 'seo', name: 'SEO', sortOrder: 40 },
  { slug: 'engineering', name: 'Engineering', sortOrder: 50 },
  { slug: 'design', name: 'Design', sortOrder: 60 },
  { slug: 'video', name: 'Video', sortOrder: 70 },
  { slug: 'motion', name: 'Motion', sortOrder: 80 },
  { slug: '3d', name: '3D', sortOrder: 90 },
  { slug: 'game-dev', name: 'Game Dev', sortOrder: 100 },
  { slug: 'marketing', name: 'Marketing', sortOrder: 110 },
  { slug: 'productivity', name: 'Productivity', sortOrder: 120 },
  { slug: 'data-analytics', name: 'Data & analytics', sortOrder: 130 },
  { slug: 'agent-workflows', name: 'Agent Workflows', sortOrder: 140 },
  { slug: 'devops', name: 'DevOps', sortOrder: 150 },
  { slug: 'finance', name: 'Finance', sortOrder: 160 },
  { slug: 'trading', name: 'Trading', sortOrder: 170 },
  { slug: 'business', name: 'Business', sortOrder: 180 },
  { slug: 'education', name: 'Education', sortOrder: 190 },
];

/** Injected Using Unisoul skill. Counted on the directory chip even with no row. */
export const FOUNDATIONAL_SKILL_DIRECTORY_SLUG = 'agent-workflows';

/**
 * Apply a model suggestion at or above this score. Below it, leave the stored
 * category alone and set category_needs_review. 0.72 keeps a clear single
 * bucket and sends a toss-up to review instead of forcing it.
 */
export const SKILL_CATEGORY_APPLY_CONFIDENCE = 0.72;

export const SKILL_MD_EXCERPT_CHARS = 1_500;

export const SKILL_CATEGORY_SOURCES = [
  'frontmatter',
  'seed',
  'classifier',
  'admin',
  'curator',
] as const;
export type SkillCategorySource = (typeof SKILL_CATEGORY_SOURCES)[number];

/**
 * Frontmatter labels that are not taxonomy names. The four seen on Community
 * rows (router, reference, setup, experimentation) are explicit. The rest are
 * close synonyms so a known label can be filed with the model off.
 * Ambiguous words that are not in this map stay for the classifier.
 */
const LABEL_TO_SLUG: Readonly<Record<string, string>> = {
  writing: 'writing',
  copywriting: 'writing',
  copy: 'writing',
  content: 'writing',
  research: 'research',
  reference: 'research',
  docs: 'research',
  documentation: 'research',
  knowledge: 'research',
  experimentation: 'research',
  experiment: 'research',
  experiments: 'research',
  sales: 'sales-outreach',
  outreach: 'sales-outreach',
  'sales-outreach': 'sales-outreach',
  crm: 'sales-outreach',
  seo: 'seo',
  engineering: 'engineering',
  code: 'engineering',
  coding: 'engineering',
  development: 'engineering',
  developer: 'engineering',
  programming: 'engineering',
  'dev-tools': 'engineering',
  devtools: 'engineering',
  robotics: 'engineering',
  design: 'design',
  ui: 'design',
  ux: 'design',
  video: 'video',
  motion: 'motion',
  animation: 'motion',
  '3d': '3d',
  'game-dev': 'game-dev',
  gamedev: 'game-dev',
  'game-development': 'game-dev',
  games: 'game-dev',
  marketing: 'marketing',
  growth: 'marketing',
  campaigns: 'marketing',
  advertising: 'marketing',
  ads: 'marketing',
  productivity: 'productivity',
  tasks: 'productivity',
  notes: 'productivity',
  onboarding: 'productivity',
  'data-analytics': 'data-analytics',
  analytics: 'data-analytics',
  data: 'data-analytics',
  metrics: 'data-analytics',
  sql: 'data-analytics',
  'agent-workflows': 'agent-workflows',
  agent: 'agent-workflows',
  agents: 'agent-workflows',
  router: 'agent-workflows',
  routing: 'agent-workflows',
  mcp: 'agent-workflows',
  persona: 'agent-workflows',
  personas: 'agent-workflows',
  workflow: 'agent-workflows',
  workflows: 'agent-workflows',
  devops: 'devops',
  setup: 'devops',
  infra: 'devops',
  infrastructure: 'devops',
  ci: 'devops',
  cloud: 'devops',
  deployment: 'devops',
  finance: 'finance',
  payments: 'finance',
  payment: 'finance',
  accounting: 'finance',
  banking: 'finance',
  bank: 'finance',
  invoices: 'finance',
  bookkeeping: 'finance',
  ledger: 'finance',
  trading: 'trading',
  trade: 'trading',
  brokerage: 'trading',
  broker: 'trading',
  crypto: 'trading',
  'crypto-exchange': 'trading',
  cryptocurrency: 'trading',
  stocks: 'trading',
  equities: 'trading',
  backtest: 'trading',
  business: 'business',
  education: 'education',
  learning: 'education',
  security: 'engineering',
};

export function isSkillCategorySource(
  value: string | null | undefined,
): value is SkillCategorySource {
  return (SKILL_CATEGORY_SOURCES as readonly string[]).includes(value ?? '');
}

export function normalizeSkillCategoryLabel(value: string): string {
  return value.trim().toLowerCase().replace(/[_/]+/g, '-').replace(/\s+/g, '-').replace(/-+/g, '-');
}

/** Exact taxonomy slug or name. A synonym is not a match. */
export function matchSkillDirectoryTaxonomy(
  value: string | null | undefined,
  taxonomy: readonly SkillDirectoryTaxonomyEntry[] = SKILL_DIRECTORY_TAXONOMY,
): SkillDirectoryTaxonomyEntry | null {
  const text = value?.trim() ?? '';
  if (!text) {
    return null;
  }
  const needle = text.toLowerCase();
  const slug = normalizeSkillCategoryLabel(text);
  return (
    taxonomy.find((entry) => entry.slug === slug || entry.name.toLowerCase() === needle) ?? null
  );
}

/** Taxonomy match, or a known non-taxonomy label mapped onto one bucket. */
export function categoryFromLabel(
  value: string | null | undefined,
  taxonomy: readonly SkillDirectoryTaxonomyEntry[] = SKILL_DIRECTORY_TAXONOMY,
): SkillDirectoryTaxonomyEntry | null {
  const exact = matchSkillDirectoryTaxonomy(value, taxonomy);
  if (exact) {
    return exact;
  }
  const text = value?.trim() ?? '';
  if (!text) {
    return null;
  }
  const slug = LABEL_TO_SLUG[normalizeSkillCategoryLabel(text)];
  if (!slug) {
    return null;
  }
  return taxonomy.find((entry) => entry.slug === slug) ?? null;
}

export function skillMdExcerpt(markdown: string | null | undefined): string | null {
  if (!markdown?.trim()) {
    return null;
  }
  let body = markdown.replace(/^\uFEFF/, '');
  if (body.startsWith('---')) {
    const end = body.indexOf('\n---', 3);
    if (end >= 0) {
      body = body.slice(end + 4);
    }
  }
  const text = body.replace(/\s+/g, ' ').trim();
  if (!text) {
    return null;
  }
  return text.slice(0, SKILL_MD_EXCERPT_CHARS);
}

export interface SkillCategoryClassifierInput {
  name: string;
  description: string | null;
  tags: readonly string[];
  excerpt: string | null;
  sourceRepo: string;
  currentLabel: string | null;
}

export interface SkillCategoryProposal {
  slug: string;
  confidence: number;
}

export type SkillCategoryClassifier = (
  input: SkillCategoryClassifierInput,
) => Promise<SkillCategoryProposal | null>;

export interface SkillDirectoryCategoryDecision {
  /** Taxonomy display name when we assign one. Otherwise the label to keep. */
  category: string | null;
  /** Taxonomy slug when this decision names a bucket, including a review proposal. */
  categorySlug: string | null;
  categorySource: SkillCategorySource | null;
  confidence: number | null;
  needsReview: boolean;
  /** Proposed taxonomy slug when the result is not applied. */
  proposal: string | null;
  /** True when a model call is the remaining way to choose a bucket. */
  needsClassifier: boolean;
  /** True when category columns should be written. */
  write: boolean;
  method: 'kept' | 'label' | 'classifier' | 'unresolved';
}

export interface DecideSkillDirectoryCategoryInput {
  existingCategory: string | null;
  existingSource: SkillCategorySource | null;
  frontmatterCategory: string | null;
  directoryCategory: string | null;
  directoryCategorySource: 'seed' | 'admin';
  proposal: SkillCategoryProposal | null;
  taxonomy?: readonly SkillDirectoryTaxonomyEntry[];
}

function clampConfidence(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

function emptyDecision(
  category: string | null,
  categorySlug: string | null,
  source: SkillCategorySource | null,
  method: SkillDirectoryCategoryDecision['method'],
  needsClassifier: boolean,
): SkillDirectoryCategoryDecision {
  return {
    category,
    categorySlug,
    categorySource: source,
    confidence: null,
    needsReview: false,
    proposal: null,
    needsClassifier,
    write: false,
    method,
  };
}

/**
 * One directory bucket, or no write. A stored taxonomy category is never
 * replaced. A known label maps without a model. A low-confidence suggestion
 * stays off the category column and raises the review flag.
 */
export function decideSkillDirectoryCategory(
  input: DecideSkillDirectoryCategoryInput,
): SkillDirectoryCategoryDecision {
  const taxonomy = input.taxonomy ?? SKILL_DIRECTORY_TAXONOMY;
  const existingValid = matchSkillDirectoryTaxonomy(input.existingCategory, taxonomy);
  if (input.existingSource === 'curator') {
    return emptyDecision(
      existingValid?.name ?? (input.existingCategory?.trim() || null),
      existingValid?.slug ?? null,
      'curator',
      'kept',
      false,
    );
  }
  if (existingValid) {
    if (input.existingSource) {
      return emptyDecision(
        existingValid.name,
        existingValid.slug,
        input.existingSource,
        'kept',
        false,
      );
    }
    const fromFrontmatter = matchSkillDirectoryTaxonomy(input.frontmatterCategory, taxonomy);
    if (fromFrontmatter && fromFrontmatter.slug === existingValid.slug) {
      return {
        category: existingValid.name,
        categorySlug: existingValid.slug,
        categorySource: 'frontmatter',
        confidence: 1,
        needsReview: false,
        proposal: null,
        needsClassifier: false,
        write: true,
        method: 'label',
      };
    }
    const fromDirectory = matchSkillDirectoryTaxonomy(input.directoryCategory, taxonomy);
    if (fromDirectory && fromDirectory.slug === existingValid.slug) {
      return {
        category: existingValid.name,
        categorySlug: existingValid.slug,
        categorySource: input.directoryCategorySource,
        confidence: 1,
        needsReview: false,
        proposal: null,
        needsClassifier: false,
        write: true,
        method: 'label',
      };
    }
    return emptyDecision(existingValid.name, existingValid.slug, null, 'kept', false);
  }

  const fromFrontmatter = categoryFromLabel(input.frontmatterCategory, taxonomy);
  if (fromFrontmatter) {
    return {
      category: fromFrontmatter.name,
      categorySlug: fromFrontmatter.slug,
      categorySource: 'frontmatter',
      confidence: 1,
      needsReview: false,
      proposal: null,
      needsClassifier: false,
      write: true,
      method: 'label',
    };
  }
  const fromDirectory = categoryFromLabel(input.directoryCategory, taxonomy);
  if (fromDirectory) {
    return {
      category: fromDirectory.name,
      categorySlug: fromDirectory.slug,
      categorySource: input.directoryCategorySource,
      confidence: 1,
      needsReview: false,
      proposal: null,
      needsClassifier: false,
      write: true,
      method: 'label',
    };
  }

  const proposed = input.proposal
    ? taxonomy.find((entry) => entry.slug === input.proposal?.slug)
    : undefined;
  if (!input.proposal || !proposed) {
    return emptyDecision(
      input.existingCategory?.trim() || null,
      null,
      input.existingSource,
      'unresolved',
      !input.proposal,
    );
  }
  const confidence = clampConfidence(input.proposal.confidence);
  if (confidence >= SKILL_CATEGORY_APPLY_CONFIDENCE) {
    return {
      category: proposed.name,
      categorySlug: proposed.slug,
      categorySource: 'classifier',
      confidence,
      needsReview: false,
      proposal: null,
      needsClassifier: false,
      write: true,
      method: 'classifier',
    };
  }
  return {
    category: input.existingCategory?.trim() || input.frontmatterCategory?.trim() || null,
    categorySlug: proposed.slug,
    categorySource: input.existingSource,
    confidence,
    needsReview: true,
    proposal: proposed.slug,
    needsClassifier: false,
    write: true,
    method: 'classifier',
  };
}

export async function decideSkillDirectoryCategoryWithClassifier(
  input: Omit<DecideSkillDirectoryCategoryInput, 'proposal'> & {
    classify?: SkillCategoryClassifier | null;
    classifierInput?: SkillCategoryClassifierInput;
  },
): Promise<SkillDirectoryCategoryDecision> {
  const preliminary = decideSkillDirectoryCategory({ ...input, proposal: null });
  if (!preliminary.needsClassifier || !input.classify || !input.classifierInput) {
    return preliminary;
  }
  let proposal: SkillCategoryProposal | null = null;
  try {
    proposal = await input.classify(input.classifierInput);
  } catch {
    proposal = null;
  }
  return decideSkillDirectoryCategory({ ...input, proposal });
}

/** Columns for an ingest or backfill update. Omitted provenance fields stay as they are. */
export function skillCategoryWrite(
  decision: SkillDirectoryCategoryDecision,
  fallback: { existingCategory: string | null; releaseCategory: string | null },
): {
  category: string | null;
  categorySource?: SkillCategorySource | null;
  categoryConfidence?: number | null;
  categoryNeedsReview?: boolean;
  categoryProposal?: string | null;
} {
  if (decision.write) {
    return {
      category: decision.category,
      categorySource: decision.categorySource,
      categoryConfidence: decision.confidence,
      categoryNeedsReview: decision.needsReview,
      categoryProposal: decision.proposal,
    };
  }
  const valid = matchSkillDirectoryTaxonomy(fallback.existingCategory);
  if (valid) {
    return { category: valid.name };
  }
  const existing = fallback.existingCategory?.trim() || null;
  if (existing) {
    return { category: existing };
  }
  return { category: fallback.releaseCategory?.trim() || null };
}
