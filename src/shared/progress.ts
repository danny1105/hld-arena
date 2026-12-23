// Pure progress derivation. Everything here is computed from existing persisted records
// (interviews, submissions, reviews, trainer interactions); nothing is stored separately and nothing is repaired.
//
// Known limitations (deliberately deferred):
//  - "Last activity" also moves when a session is saved again (drawing autosaves), not only on submissions/evaluations.
//  - A drawing identical to an already-reviewed one reuses that review (existing dedup), so the later attempt shows no evaluation of its own.
//  - Score comparability looks at the rubric version only, not prompt, schema or model versions.
//  - The score-trend x axis is ordinal (one step per evaluation), not proportional to elapsed time.
import { TRACKS, type Difficulty, type Question } from '../../content/questions.js';
import { CATEGORIES, RUBRIC_VERSION } from '../review/rubric.js';

// ---- raw records (what the database layer hands over) -----------------------------------------

export interface RawInterview {
  id: string; questionId: string; createdAt: string; updatedAt: string;
  /** The saved canvas has at least one non-deleted element. */
  hasDrawing: boolean;
  submissionCount: number;
  /** COMPLETED trainer interactions (hints / direction checks) for this interview. */
  assistedInteractions: number;
}
export type AssistClass = 'independent' | 'assisted' | 'unknown';
export interface RawSubmission {
  id: string; interviewId: string; createdAt: string;
  /** Assistance snapshot stored with the submission; null for legacy submissions without one. */
  assistance: 'independent' | 'assisted' | null; hintsUsed: number | null;
}
/** A review that finished with status COMPLETED. Failed, cancelled and interrupted reviews are never passed in. */
export interface RawEvaluation {
  id: string; submissionId: string; interviewId: string; createdAt: string; completedAt: string | null;
  score: number | null; verdict: string | null; rubricVersion: string; summary: string | null;
  dimensions: { id: string; score: number | null; applicable: boolean }[] | null;
}
export interface RawQuestionRow { id: string; title: string; category: string; difficulty: string }
export interface ProgressRecords {
  interviews: RawInterview[]; submissions: RawSubmission[]; evaluations: RawEvaluation[]; questions: RawQuestionRow[];
}

// ---- derived model ----------------------------------------------------------------------------

export type ProgressStatus = 'unattempted' | 'attempted' | 'completed';
export type InvalidScoreReason = 'missing' | 'non-finite' | 'out-of-range';

export interface DimensionScore { id: string; name: string; score: number | null; max: number; applicable: boolean }
export interface EvaluationItem {
  id: string; submissionId: string; at: string; score: number | null; verdict: string | null; rubricVersion: string;
  /** False for a COMPLETED review whose score is missing, non-finite or outside 0-100. Kept for visibility, never counted. */
  valid: boolean; invalidReason: InvalidScoreReason | null;
  /** The stored value of an out-of-range score, so it stays identifiable (null for missing or non-finite values). */
  rawScore: number | null;
  /** Same rubric version as the question's latest valid evaluation, so its score can be compared with it. */
  comparable: boolean;
  summary: string | null; dimensions: DimensionScore[]; assistance: AssistClass; hintsUsed: number | null;
}
export interface AttemptItem {
  id: string; number: number;
  /** When the design session was created (the question was drawn). Not necessarily when drawing began. */
  startedAt: string;
  updatedAt: string;
  assistance: AssistClass; assistedInteractions: number; submissionCount: number;
  /** Latest comparable valid score within this attempt (null when it has none). */
  score: number | null;
  evaluations: EvaluationItem[];
}
export interface QuestionProgress {
  id: string; title: string; category: string; difficulty: Difficulty | string; tracks: string[]; inBank: boolean;
  status: ProgressStatus;
  attempts: number;
  /** Valid (scored) successful evaluations only. */
  evaluations: number;
  /** COMPLETED reviews excluded because their score is invalid. */
  invalidEvaluations: number;
  // Overall history: every valid attempt, assisted or not.
  latestScore: number | null; latestVerdict: string | null; bestScore: number | null;
  /** Assistance class of the attempt that produced the latest score. */
  latestAssistance: AssistClass | null;
  /** Overall change (includes assisted and unknown attempts): last comparable attempt score minus first; null below two attempts. */
  improvement: number | null; comparableAttempts: number;
  // Independent-only history: attempts classified 'independent'. Assisted and unknown attempts never contribute.
  independentLatestScore: number | null;
  /** Primary improvement metric: last independent attempt score minus first, on one rubric version; null below two. */
  independentImprovement: number | null; independentComparableAttempts: number; independentBasisRubric: string | null;
  /** Rubric version of the latest valid evaluation: the basis for best score and overall change. */
  basisRubric: string | null; otherRubricEvaluations: number;
  lastActivity: string | null;
  attemptHistory: AttemptItem[];
}
export interface GroupRow { key: string; label: string; total: number; attempted: number; completed: number; avgLatestScore: number | null; scoredQuestions: number }
export interface TrendPoint { evaluationId: string; questionId: string; title: string; at: string; score: number; assistance: AssistClass }
export interface ProgressOverview {
  totalQuestions: number; attemptedQuestions: number; completedQuestions: number;
  /** Attempted but not yet successfully evaluated. */
  inProgressQuestions: number; unattemptedQuestions: number;
  /** total - completed: questions without any successful evaluation. */
  remainingQuestions: number;
  completionPct: number;
  totalAttempts: number; attemptsOnRetiredQuestions: number; retiredQuestions: number;
  totalEvaluations: number;
  /** COMPLETED reviews ignored because their score is invalid (all questions, including retired). */
  invalidEvaluations: number;
  avgLatestScore: number | null; scoredQuestions: number; excludedFromAverage: number;
  /** Average of the latest independent score per question (current rubric only). */
  independentAvgLatestScore: number | null; independentScoredQuestions: number;
  independentAttempts: number; assistedAttempts: number; unknownAssistanceAttempts: number;
}
export interface ProgressReport {
  rubricVersion: string;
  overview: ProgressOverview;
  questions: QuestionProgress[];
  retired: QuestionProgress[];
  breakdowns: { difficulty: GroupRow[]; category: GroupRow[]; track: GroupRow[] };
  trend: TrendPoint[];
  /** Valid evaluations left out of the trend because they used a different rubric version. */
  trendExcluded: number;
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const mean = (xs: number[]) => (xs.length ? r1(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
const byTime = (a: { at: string; id: string }, b: { at: string; id: string }) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const DIFF_ORDER = ['easy', 'medium', 'hard'];

/** Why a score cannot count as a successful evaluation, or null when it is a finite number in 0-100 (0 and 100 included). */
export function scoreProblem(score: unknown): InvalidScoreReason | null {
  if (typeof score === 'number') return !Number.isFinite(score) ? 'non-finite' : score < 0 || score > 100 ? 'out-of-range' : null;
  return 'missing';
}

function dimensionsOf(raw: RawEvaluation['dimensions']): DimensionScore[] {
  if (!raw) return [];
  return CATEGORIES.flatMap((c) => {
    const d = raw.find((x) => x.id === c.id);
    return d ? [{ id: c.id, name: c.name, max: c.max, applicable: d.applicable && d.score !== null, score: d.applicable ? d.score : null }] : [];
  });
}

/**
 * Assistance of one attempt, using only what is recorded:
 *  - a completed trainer request, or any submission snapshot saying "assisted" => assisted
 *  - submissions exist and none carries a snapshot (legacy)                    => unknown
 *  - at least one snapshot says independent (a snapshot covers all earlier trainer use) => independent
 *  - no submissions (drawing only): independent only if the session was created after assistance tracking began
 *    anywhere in this database (`trackingSince`: the earliest submission snapshot); otherwise unknown.
 */
function classifyAssistance(iv: RawInterview, snaps: RawSubmission[], trackingSince: string | null): AssistClass {
  if (iv.assistedInteractions > 0 || snaps.some((s) => s.assistance === 'assisted')) return 'assisted';
  if (snaps.length > 0) return snaps.every((s) => s.assistance === null) ? 'unknown' : 'independent';
  return trackingSince !== null && iv.createdAt >= trackingSince ? 'independent' : 'unknown';
}

function buildQuestion(
  meta: { id: string; title: string; category: string; difficulty: string; tracks: string[]; inBank: boolean },
  interviews: RawInterview[], subs: Map<string, RawSubmission[]>, evals: Map<string, RawEvaluation[]>, trackingSince: string | null,
): QuestionProgress {
  const evalAt = (e: RawEvaluation) => e.completedAt ?? e.createdAt;
  const chrono = (xs: RawEvaluation[]) => [...xs].sort((a, b) => byTime({ at: evalAt(a), id: a.id }, { at: evalAt(b), id: b.id }));
  const isValid = (e: RawEvaluation) => scoreProblem(e.score) === null;
  const rawOf = (ivId: string) => evals.get(ivId) ?? [];

  // Attempt order is by session creation time only, so later saves never reorder history.
  const ordered = [...interviews].sort((a, b) => byTime({ at: a.createdAt, id: a.id }, { at: b.createdAt, id: b.id }));
  const subById = new Map([...subs.values()].flat().map((s) => [s.id, s]));

  const allValid = chrono(ordered.flatMap((iv) => rawOf(iv.id).filter(isValid)));
  const latest = allValid.at(-1) ?? null;
  const basis = latest?.rubricVersion ?? null;
  const comparable = (e: RawEvaluation) => isValid(e) && e.rubricVersion === basis;
  const scored = allValid.filter(comparable);

  const attemptHistory: AttemptItem[] = ordered.map((iv, i) => {
    const snaps = subs.get(iv.id) ?? [];
    const last = chrono(rawOf(iv.id).filter(comparable)).at(-1);
    return {
      id: iv.id, number: i + 1, startedAt: iv.createdAt, updatedAt: iv.updatedAt,
      assistance: classifyAssistance(iv, snaps, trackingSince),
      assistedInteractions: iv.assistedInteractions, submissionCount: iv.submissionCount, score: last ? last.score : null,
      evaluations: chrono(rawOf(iv.id)).map((e): EvaluationItem => {
        const snap = subById.get(e.submissionId);
        const problem = scoreProblem(e.score);
        return {
          id: e.id, submissionId: e.submissionId, at: evalAt(e), score: problem ? null : e.score, verdict: e.verdict, rubricVersion: e.rubricVersion,
          valid: problem === null, invalidReason: problem, rawScore: problem === 'out-of-range' ? e.score : null,
          comparable: comparable(e), summary: e.summary, dimensions: dimensionsOf(e.dimensions),
          assistance: snap?.assistance ?? 'unknown', hintsUsed: snap?.hintsUsed ?? null,
        };
      }),
    };
  });

  const scoredAttempts = attemptHistory.filter((a) => a.score !== null);
  const improvement = scoredAttempts.length >= 2 ? r1(scoredAttempts.at(-1)!.score! - scoredAttempts[0]!.score!) : null;

  // Independent-only: its own rubric basis (the latest independent evaluation), so assisted work can neither hide nor mix into it.
  const independent = attemptHistory.filter((a) => a.assistance === 'independent');
  const lastIndependent = chrono(independent.flatMap((a) => rawOf(a.id).filter(isValid))).at(-1) ?? null;
  const indBasis = lastIndependent?.rubricVersion ?? null;
  const indScores = independent.flatMap((a) => {
    const l = chrono(rawOf(a.id).filter((e) => isValid(e) && e.rubricVersion === indBasis)).at(-1);
    return l ? [l.score!] : [];
  });

  const stamps = [...ordered.map((iv) => iv.updatedAt), ...allValid.map(evalAt)].sort();

  return {
    ...meta, status: allValid.length ? 'completed' : ordered.length ? 'attempted' : 'unattempted',
    attempts: ordered.length, evaluations: allValid.length,
    invalidEvaluations: ordered.reduce((n, iv) => n + rawOf(iv.id).filter((e) => !isValid(e)).length, 0),
    latestScore: latest?.score ?? null, latestVerdict: latest?.verdict ?? null,
    bestScore: scored.length ? Math.max(...scored.map((e) => e.score!)) : null,
    latestAssistance: latest ? attemptHistory.find((a) => a.evaluations.some((e) => e.id === latest.id))?.assistance ?? null : null,
    improvement, comparableAttempts: scoredAttempts.length,
    independentLatestScore: lastIndependent?.score ?? null,
    independentImprovement: indScores.length >= 2 ? r1(indScores.at(-1)! - indScores[0]!) : null,
    independentComparableAttempts: indScores.length, independentBasisRubric: indBasis,
    basisRubric: basis, otherRubricEvaluations: allValid.filter((e) => !comparable(e)).length,
    lastActivity: stamps.at(-1) ?? null, attemptHistory,
  };
}

function groupRows(rows: QuestionProgress[], keyOf: (q: QuestionProgress) => string[], labels: [string, string][], rubric: string): GroupRow[] {
  return labels.map(([key, label]) => {
    const inGroup = rows.filter((q) => keyOf(q).includes(key));
    const scored = inGroup.filter((q) => q.status === 'completed' && q.basisRubric === rubric && q.latestScore !== null).map((q) => q.latestScore!);
    return {
      key, label, total: inGroup.length, attempted: inGroup.filter((q) => q.attempts > 0).length,
      completed: inGroup.filter((q) => q.status === 'completed').length, avgLatestScore: mean(scored), scoredQuestions: scored.length,
    };
  });
}

/**
 * Qualifying attempt: an interview whose canvas holds a drawing or that has a submission (merely drawing a question does not count).
 * Successful evaluation: a review that finished COMPLETED with a finite score in 0-100. Failed, cancelled and interrupted reviews never
 * reach this function; COMPLETED reviews with an invalid score are kept visible but excluded from every figure.
 */
export function computeProgress(rec: ProgressRecords, bank: readonly Omit<Question, 'problem'>[], rubric: string = RUBRIC_VERSION): ProgressReport {
  const qualifying = rec.interviews.filter((iv) => iv.hasDrawing || iv.submissionCount > 0);
  const ivByQ = new Map<string, RawInterview[]>();
  for (const iv of qualifying) ivByQ.set(iv.questionId, [...(ivByQ.get(iv.questionId) ?? []), iv]);
  const subs = new Map<string, RawSubmission[]>();
  for (const s of rec.submissions) subs.set(s.interviewId, [...(subs.get(s.interviewId) ?? []), s]);
  const evals = new Map<string, RawEvaluation[]>();
  for (const e of rec.evaluations) evals.set(e.interviewId, [...(evals.get(e.interviewId) ?? []), e]);
  // Assistance tracking is known to be active from the first submission that carries a snapshot.
  const trackingSince = rec.submissions.filter((s) => s.assistance !== null).map((s) => s.createdAt).sort()[0] ?? null;

  const inBankIds = new Set(bank.map((q) => q.id));
  const questions = bank.map((q) => buildQuestion({ id: q.id, title: q.title, category: q.category, difficulty: q.difficulty, tracks: [...q.tracks], inBank: true }, ivByQ.get(q.id) ?? [], subs, evals, trackingSince));
  const rowById = new Map(rec.questions.map((q) => [q.id, q]));
  // History for questions that left the bank is kept and shown explicitly, never dropped.
  const retired = [...ivByQ.keys()].filter((id) => !inBankIds.has(id)).sort().map((id) => {
    const m = rowById.get(id);
    return buildQuestion({ id, title: m?.title ?? id, category: m?.category ?? 'Unknown', difficulty: m?.difficulty ?? 'unknown', tracks: [], inBank: false }, ivByQ.get(id)!, subs, evals, trackingSince);
  });

  const everything = [...questions, ...retired];
  const attempts = everything.flatMap((q) => q.attemptHistory);
  const completed = questions.filter((q) => q.status === 'completed');
  const avgScores = completed.filter((q) => q.basisRubric === rubric && q.latestScore !== null).map((q) => q.latestScore!);
  const indScores = questions.filter((q) => q.independentBasisRubric === rubric && q.independentLatestScore !== null).map((q) => q.independentLatestScore!);
  const attempted = questions.filter((q) => q.attempts > 0).length;
  const total = questions.length;

  const trend: TrendPoint[] = [];
  let trendExcluded = 0;
  for (const q of everything) for (const a of q.attemptHistory) for (const e of a.evaluations) {
    if (!e.valid || e.score === null) continue;
    if (e.rubricVersion !== rubric) { trendExcluded++; continue; }
    trend.push({ evaluationId: e.id, questionId: q.id, title: q.title, at: e.at, score: e.score, assistance: a.assistance });
  }
  trend.sort((a, b) => byTime({ at: a.at, id: a.evaluationId }, { at: b.at, id: b.evaluationId }));

  const categories = [...new Set(questions.map((q) => q.category))].sort().map((c): [string, string] => [c, c]);
  return {
    rubricVersion: rubric,
    overview: {
      totalQuestions: total, attemptedQuestions: attempted, completedQuestions: completed.length,
      inProgressQuestions: attempted - completed.length, unattemptedQuestions: total - attempted,
      remainingQuestions: total - completed.length,
      completionPct: total ? r1((completed.length / total) * 100) : 0,
      totalAttempts: attempts.length, attemptsOnRetiredQuestions: retired.reduce((n, q) => n + q.attempts, 0), retiredQuestions: retired.length,
      totalEvaluations: everything.reduce((n, q) => n + q.evaluations, 0),
      invalidEvaluations: everything.reduce((n, q) => n + q.invalidEvaluations, 0),
      avgLatestScore: mean(avgScores), scoredQuestions: avgScores.length, excludedFromAverage: completed.length - avgScores.length,
      independentAvgLatestScore: mean(indScores), independentScoredQuestions: indScores.length,
      independentAttempts: attempts.filter((a) => a.assistance === 'independent').length,
      assistedAttempts: attempts.filter((a) => a.assistance === 'assisted').length,
      unknownAssistanceAttempts: attempts.filter((a) => a.assistance === 'unknown').length,
    },
    questions, retired,
    breakdowns: {
      difficulty: groupRows(questions, (q) => [q.difficulty], DIFF_ORDER.map((d): [string, string] => [d, d[0]!.toUpperCase() + d.slice(1)]), rubric),
      category: groupRows(questions, (q) => [q.category], categories, rubric),
      track: groupRows(questions, (q) => q.tracks, TRACKS.map((t): [string, string] => [t.id, t.label]), rubric),
    },
    trend, trendExcluded,
  };
}
