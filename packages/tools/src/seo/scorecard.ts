import type { CheckResult, Finding, Severity } from '../types.js';

export const SEVERITY_ORDER: Readonly<Record<Severity, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

export interface Issue {
  id: string;
  severity: Severity;
  /** Share of the check's weight this issue costs, 0-1. Use 0 for information only. */
  loss: number;
  title: string;
  detail: string;
  fix: string;
  evidence?: string[];
  /** Highest total score possible while this issue stands, for problems nothing can offset. */
  cap?: number;
}

export interface Analysis<TData> {
  score: number;
  findings: Finding[];
  checks: CheckResult[];
  data: TData;
}

export function rankFindings(findings: Finding[]): Finding[] {
  return findings.sort(
    (a, b) =>
      b.impact - a.impact ||
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

export const round1 = (value: number): number => Math.round(value * 10) / 10;

/** Keeps evidence lists short enough to read. */
export function sample(items: readonly string[], max = 5): string[] {
  const cut = items.slice(0, max).map((s) => (s.length > 200 ? `${s.slice(0, 197)}...` : s));
  if (items.length > max) cut.push(`and ${items.length - max} more`);
  return cut;
}

/**
 * Weighted checks. The score is the weight earned over the weight of the checks that apply,
 * times 100, then limited by the lowest cap raised. An issue's impact is the points it costs.
 */
export class Scorecard {
  private readonly entries: { check: CheckResult; issues: Issue[] }[] = [];

  check(id: string, title: string, weight: number, issues: (Issue | false | undefined)[]): void {
    const raised = issues.filter((issue): issue is Issue => Boolean(issue));
    const loss = Math.min(
      1,
      raised.reduce((sum, issue) => sum + issue.loss, 0),
    );
    const earned = Math.round((1 - loss) * 1000) / 1000;
    this.entries.push({
      check: {
        id,
        title,
        weight,
        earned,
        status: earned >= 1 ? 'pass' : earned >= 0.5 ? 'warn' : 'fail',
      },
      issues: raised,
    });
  }

  notApplicable(id: string, title: string, weight: number): void {
    this.entries.push({
      check: { id, title, weight, earned: 0, status: 'not_applicable' },
      issues: [],
    });
  }

  finish<TData>(data: TData): Analysis<TData> {
    const applicable = this.entries.filter((e) => e.check.status !== 'not_applicable');
    const total = applicable.reduce((sum, e) => sum + e.check.weight, 0);
    const earned = applicable.reduce((sum, e) => sum + e.check.weight * e.check.earned, 0);
    const caps = applicable.flatMap((e) => e.issues.map((i) => i.cap ?? 100));
    const score = Math.min(total === 0 ? 0 : Math.round((earned / total) * 100), ...caps);
    const findings = applicable.flatMap(({ check, issues }) => {
      const loss = issues.reduce((sum, issue) => sum + issue.loss, 0);
      return issues.map((issue): Finding => {
        const share = issue.loss / Math.max(1, loss);
        const points = (check.weight * share * 100) / total;
        return {
          id: issue.id,
          check: check.id,
          severity: issue.severity,
          impact: round1(Math.max(points, 100 - (issue.cap ?? 100))),
          title: issue.title,
          detail: issue.detail,
          fix: issue.fix,
          ...(issue.evidence && issue.evidence.length > 0 ? { evidence: issue.evidence } : {}),
        };
      });
    });
    return {
      score,
      findings: rankFindings(findings),
      checks: this.entries.map((e) => e.check),
      data,
    };
  }
}
