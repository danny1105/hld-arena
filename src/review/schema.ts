import { z } from 'zod';
import { toClaudeJsonSchema } from './jsonschema.js';
import { CATEGORIES, CATEGORY_IDS, computeScore, maxFor, REVIEW_SCHEMA_VERSION, type CategoryId } from './rubric.js';

const str = z.string().trim().min(1);
const strs = z.array(str);

const categoryScore = z.object({
  id: z.enum(CATEGORY_IDS),
  applicable: z.boolean(),
  score: z.number().nullable(),
  explanation: str, // mandatory; for N/A it must justify why the category is irrelevant
  evidence: strs,
  missingConsiderations: strs,
  improvements: strs,
});

export const reportSchema = z.object({
  schemaVersion: z.literal(REVIEW_SCHEMA_VERSION),
  executiveSummary: z.object({
    overallAssessment: str,
    keyStrengths: strs,
    keyWeaknesses: strs,
    designMaturity: z.enum(['junior', 'mid', 'senior', 'staff', 'principal']),
    staffReadiness: z.object({ assessment: z.enum(['not_ready', 'approaching', 'meets', 'exceeds']), rationale: str }),
  }),
  architectureUnderstanding: z.object({
    summary: str,
    components: z.array(z.object({ name: str, responsibility: str })),
    flows: z.array(z.object({ name: str, description: str })),
    decisions: z.array(z.object({ decision: str, basis: z.enum(['explicit', 'inferred', 'ambiguous']) })),
    ambiguities: strs,
  }),
  categoryScores: z.array(categoryScore),
  findings: z.array(z.object({
    title: str,
    severity: z.enum(['critical', 'high', 'medium', 'low']),
    classification: z.enum(['confirmed_flaw', 'missing_consideration', 'ambiguity']),
    affectedComponents: strs,
    evidence: strs,
    explanation: str,
    productionImpact: str,
    remediation: str,
    tradeoffs: str,
  })),
  failureScenarios: z.array(z.object({
    trigger: str,
    expectedBehavior: str,
    recoveryPresent: strs,
    recoveryMissing: strs,
    dataRisks: str,
    improvements: strs,
  })),
  followUpQuestions: z.array(str).min(5).max(10),
  improvements: z.object({
    critical: strs,
    highImpact: strs,
    optional: strs,
    alternatives: z.array(z.object({ approach: str, tradeoffs: str })),
  }),
  learningRecommendations: z.array(z.object({ concept: str, why: str })),
});

export type Report = z.infer<typeof reportSchema>;

/** JSON Schema handed to the CLI (--json-schema). Cross-field rules are enforced in validateReport. */
export const reportJsonSchema = () => toClaudeJsonSchema(reportSchema);

export class ReportError extends Error {}

export interface ValidatedReport { report: Report; score: number; verdict: string }

/** Full validation: structure, one entry per category, N/A rules, score ranges. Never clamps. */
export function validateReport(raw: unknown): ValidatedReport {
  const parsed = reportSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 8).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new ReportError(`report failed schema validation: ${issues.join('; ')}`);
  }
  const report = parsed.data;
  const ids = new Set<CategoryId>(report.categoryScores.map((c) => c.id));
  if (ids.size !== CATEGORIES.length || report.categoryScores.length !== CATEGORIES.length) {
    throw new ReportError('categoryScores must contain each rubric category exactly once');
  }
  for (const c of report.categoryScores) {
    if (!c.applicable && c.score !== null) throw new ReportError(`category ${c.id}: not-applicable categories must have score null`);
    if (c.applicable && c.score === null) throw new ReportError(`category ${c.id}: applicable category needs a score (max ${maxFor(c.id)})`);
  }
  try {
    const { score, verdict } = computeScore(report.categoryScores);
    return { report, score, verdict };
  } catch (e) {
    throw new ReportError(e instanceof Error ? e.message : String(e));
  }
}
