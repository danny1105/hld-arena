import { DatabaseSync } from 'node:sqlite';
import type { Question } from '../../content/questions.js';
import type { ProgressRecords } from '../shared/progress.js';

export interface SceneData { elements: unknown[]; appState: Record<string, unknown>; files: Record<string, unknown> }
export interface Interview extends SceneData {
  id: string; questionId: string; title: string; elapsedMs: number; status: string; updatedAt: string;
  /**
   * The curated scenario this session was started with: the authoritative copy for evaluation and the trainer.
   * null for sessions created before problem statements existed (they are never backfilled).
   */
  problemStatement: string | null;
}
export interface SubmissionRow {
  id: string; interviewId: string; contentHash: string; createdAt: string;
  png: Uint8Array; excalidraw: string; context: string; metadata: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS questions (id TEXT PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL, difficulty TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS interviews (
  id TEXT PRIMARY KEY,
  question_id TEXT NOT NULL REFERENCES questions(id),
  status TEXT NOT NULL CHECK (status IN ('active','archived')),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  elapsed_ms INTEGER NOT NULL DEFAULT 0,
  elements TEXT NOT NULL DEFAULT '[]', app_state TEXT NOT NULL DEFAULT '{}', files TEXT NOT NULL DEFAULT '{}',
  problem_statement TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_interview ON interviews(status) WHERE status = 'active';
CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY,
  interview_id TEXT NOT NULL REFERENCES interviews(id),
  content_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  design_png BLOB NOT NULL, design_excalidraw TEXT NOT NULL, context_json TEXT NOT NULL, metadata_json TEXT NOT NULL,
  UNIQUE (interview_id, content_hash)
);
CREATE TRIGGER IF NOT EXISTS submissions_no_update BEFORE UPDATE ON submissions
  BEGIN SELECT RAISE(ABORT, 'submissions are immutable'); END;
CREATE TRIGGER IF NOT EXISTS submissions_no_delete BEFORE DELETE ON submissions
  BEGIN SELECT RAISE(ABORT, 'submissions are immutable'); END;
CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL REFERENCES submissions(id),
  dedup_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING','RUNNING','COMPLETED','FAILED','CANCELLED','INTERRUPTED')),
  model TEXT NOT NULL, effort TEXT NOT NULL, prompt_version TEXT NOT NULL, rubric_version TEXT NOT NULL, schema_version TEXT NOT NULL,
  budget_usd REAL NOT NULL,
  created_at TEXT NOT NULL, started_at TEXT, completed_at TEXT,
  report TEXT, score REAL, verdict TEXT,
  usage TEXT, cost_usd REAL, cost_kind TEXT NOT NULL DEFAULT 'unknown', models_reported TEXT, restrictions_verified INTEGER,
  error_code TEXT, error_message TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_review ON reviews((1)) WHERE status IN ('PENDING','RUNNING');
CREATE UNIQUE INDEX IF NOT EXISTS one_live_review_per_key ON reviews(dedup_key) WHERE status IN ('PENDING','RUNNING','COMPLETED');

CREATE TABLE IF NOT EXISTS trainer_auth (interview_id TEXT PRIMARY KEY REFERENCES interviews(id), authorized_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS trainer_interactions (
  id TEXT PRIMARY KEY,
  interview_id TEXT NOT NULL REFERENCES interviews(id),
  action TEXT NOT NULL CHECK (action IN ('hint','deeper','direction')),
  status TEXT NOT NULL CHECK (status IN ('PENDING','RUNNING','COMPLETED','FAILED','CANCELLED','INTERRUPTED')),
  dedup_key TEXT NOT NULL, draft_hash TEXT NOT NULL, topic TEXT, depth INTEGER, parent_id TEXT,
  elapsed_ms INTEGER NOT NULL, budget_usd REAL NOT NULL, model TEXT NOT NULL, effort TEXT NOT NULL,
  prompt_version TEXT NOT NULL, schema_version TEXT NOT NULL,
  created_at TEXT NOT NULL, started_at TEXT, completed_at TEXT,
  response TEXT, models_reported TEXT, usage TEXT, cost_usd REAL, cost_kind TEXT NOT NULL DEFAULT 'unknown',
  error_code TEXT, error_message TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_trainer ON trainer_interactions((1)) WHERE status IN ('PENDING','RUNNING');
CREATE UNIQUE INDEX IF NOT EXISTS one_live_trainer_per_key ON trainer_interactions(dedup_key) WHERE status IN ('PENDING','RUNNING','COMPLETED');
`;

export type TrainerStatus = ReviewStatus;
export interface TrainerRow {
  id: string; interviewId: string; action: 'hint' | 'deeper' | 'direction'; status: TrainerStatus; dedupKey: string; draftHash: string;
  topic: string | null; depth: number | null; parentId: string | null; elapsedMs: number; budgetUsd: number;
  model: string; effort: string; promptVersion: string; schemaVersion: string;
  createdAt: string; startedAt: string | null; completedAt: string | null;
  response: unknown | null; modelsReported: string[]; usage: unknown | null; costUsd: number | null; costKind: 'provider' | 'estimated' | 'unknown';
  errorCode: string | null; errorMessage: string | null;
}
export type TrainerInsert = Pick<TrainerRow, 'id' | 'interviewId' | 'action' | 'dedupKey' | 'draftHash' | 'topic' | 'depth' | 'parentId' | 'elapsedMs' | 'budgetUsd' | 'model' | 'effort' | 'promptVersion' | 'schemaVersion'>;
export interface TrainerFinish {
  status: Exclude<TrainerStatus, 'PENDING' | 'RUNNING'>; completedAt: string; response?: unknown; usage?: unknown; costUsd?: number | null;
  costKind?: 'provider' | 'estimated' | 'unknown'; modelsReported?: string[]; errorCode?: string; errorMessage?: string;
}

export type ReviewStatus = 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED' | 'INTERRUPTED';
export interface ReviewRow {
  id: string; submissionId: string; dedupKey: string; status: ReviewStatus;
  model: string; effort: string; promptVersion: string; rubricVersion: string; schemaVersion: string; budgetUsd: number;
  createdAt: string; startedAt: string | null; completedAt: string | null;
  report: unknown | null; score: number | null; verdict: string | null;
  usage: unknown | null; costUsd: number | null; costKind: 'provider' | 'estimated' | 'unknown';
  modelsReported: string[]; restrictionsVerified: boolean | null;
  errorCode: string | null; errorMessage: string | null;
}
export interface ReviewFinish {
  status: Exclude<ReviewStatus, 'PENDING' | 'RUNNING'>; completedAt: string;
  report?: unknown; score?: number; verdict?: string; usage?: unknown; costUsd?: number | null;
  costKind?: 'provider' | 'estimated' | 'unknown'; modelsReported?: string[]; restrictionsVerified?: boolean | null;
  errorCode?: string; errorMessage?: string;
}

const j = (v: unknown) => (v === undefined || v === null ? null : JSON.stringify(v));
const parse = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : null);

export function openDb(path: string) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  // Databases created before problem statements existed: add the nullable column; existing rows stay NULL.
  if (!db.prepare('PRAGMA table_info(interviews)').all().some((c) => c.name === 'problem_statement')) {
    db.exec('ALTER TABLE interviews ADD COLUMN problem_statement TEXT');
  }

  const toInterview = (r: Record<string, unknown>): Interview => ({
    id: r.id as string, questionId: r.question_id as string, title: r.title as string,
    elapsedMs: r.elapsed_ms as number, status: r.status as string, updatedAt: r.updated_at as string,
    problemStatement: (r.problem_statement as string | null) ?? null,
    elements: JSON.parse(r.elements as string), appState: JSON.parse(r.app_state as string), files: JSON.parse(r.files as string),
  });
  const toReview = (r: Record<string, unknown>): ReviewRow => ({
    id: r.id as string, submissionId: r.submission_id as string, dedupKey: r.dedup_key as string, status: r.status as ReviewStatus,
    model: r.model as string, effort: r.effort as string, promptVersion: r.prompt_version as string,
    rubricVersion: r.rubric_version as string, schemaVersion: r.schema_version as string, budgetUsd: r.budget_usd as number,
    createdAt: r.created_at as string, startedAt: (r.started_at as string | null) ?? null, completedAt: (r.completed_at as string | null) ?? null,
    report: parse(r.report), score: (r.score as number | null) ?? null, verdict: (r.verdict as string | null) ?? null,
    usage: parse(r.usage), costUsd: (r.cost_usd as number | null) ?? null, costKind: r.cost_kind as ReviewRow['costKind'],
    modelsReported: parse(r.models_reported) ?? [], restrictionsVerified: r.restrictions_verified === null ? null : r.restrictions_verified === 1,
    errorCode: (r.error_code as string | null) ?? null, errorMessage: (r.error_message as string | null) ?? null,
  });
  const toTrainer = (r: Record<string, unknown>): TrainerRow => ({
    id: r.id as string, interviewId: r.interview_id as string, action: r.action as TrainerRow['action'], status: r.status as TrainerStatus,
    dedupKey: r.dedup_key as string, draftHash: r.draft_hash as string, topic: (r.topic as string | null) ?? null,
    depth: (r.depth as number | null) ?? null, parentId: (r.parent_id as string | null) ?? null, elapsedMs: r.elapsed_ms as number,
    budgetUsd: r.budget_usd as number, model: r.model as string, effort: r.effort as string, promptVersion: r.prompt_version as string,
    schemaVersion: r.schema_version as string, createdAt: r.created_at as string, startedAt: (r.started_at as string | null) ?? null,
    completedAt: (r.completed_at as string | null) ?? null, response: parse(r.response), modelsReported: parse(r.models_reported) ?? [],
    usage: parse(r.usage), costUsd: (r.cost_usd as number | null) ?? null, costKind: r.cost_kind as TrainerRow['costKind'],
    errorCode: (r.error_code as string | null) ?? null, errorMessage: (r.error_message as string | null) ?? null,
  });
  const SELECT = `SELECT i.*, q.title FROM interviews i JOIN questions q ON q.id = i.question_id`;

  const api = {
    close: () => db.close(),

    getInterview(id: string): Interview | null {
      const r = db.prepare(`${SELECT} WHERE i.id = ?`).get(id);
      return r ? toInterview(r) : null;
    },
    getActive(): Interview | null {
      const r = db.prepare(`${SELECT} WHERE i.status = 'active'`).get();
      return r ? toInterview(r) : null;
    },
    listInterviews(): { id: string; title: string; status: string; elapsedMs: number; updatedAt: string }[] {
      return db.prepare(`${SELECT} ORDER BY i.created_at DESC`).all().map((r) => ({
        id: r.id as string, title: r.title as string, status: r.status as string,
        elapsedMs: r.elapsed_ms as number, updatedAt: r.updated_at as string,
      }));
    },

    /**
     * Archives any active interview (kept intact) and starts a new one, atomically. `seed` is the new session's
     * initial canvas and its authoritative problem statement, written in the same transaction (exactly once).
     */
    startInterview(id: string, q: Question, now: string, seed?: { elements: unknown[]; problemStatement: string }): Interview {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('INSERT OR REPLACE INTO questions (id, title, category, difficulty) VALUES (?,?,?,?)')
          .run(q.id, q.title, q.category, q.difficulty);
        db.prepare(`UPDATE interviews SET status = 'archived' WHERE status = 'active'`).run();
        db.prepare(`INSERT INTO interviews (id, question_id, status, created_at, updated_at, elements, problem_statement) VALUES (?,?,'active',?,?,?,?)`)
          .run(id, q.id, now, now, JSON.stringify(seed?.elements ?? []), seed?.problemStatement ?? null);
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      return api.getInterview(id)!;
    },

    /** Single-statement (atomic) overwrite; an error leaves the previous row untouched. */
    saveScene(id: string, s: SceneData, elapsedMs: number, now: string): boolean {
      const r = db.prepare('UPDATE interviews SET elements=?, app_state=?, files=?, elapsed_ms=?, updated_at=? WHERE id=?')
        .run(JSON.stringify(s.elements), JSON.stringify(s.appState), JSON.stringify(s.files), Math.max(0, Math.round(elapsedMs)), now, id);
      return Number(r.changes) === 1;
    },

    getQuestion(id: string): Question | null {
      const r = db.prepare('SELECT * FROM questions WHERE id = ?').get(id);
      return r ? (r as unknown as Question) : null;
    },

    findSubmission(interviewId: string, hash: string): { id: string; createdAt: string } | null {
      const r = db.prepare('SELECT id, created_at FROM submissions WHERE interview_id = ? AND content_hash = ?').get(interviewId, hash);
      return r ? { id: r.id as string, createdAt: r.created_at as string } : null;
    },
    insertSubmission(s: SubmissionRow): void {
      db.prepare(`INSERT INTO submissions (id, interview_id, content_hash, created_at, design_png, design_excalidraw, context_json, metadata_json)
                  VALUES (?,?,?,?,?,?,?,?)`).run(s.id, s.interviewId, s.contentHash, s.createdAt, s.png, s.excalidraw, s.context, s.metadata);
    },
    /** Latest submission of an interview (by creation time), or null. */
    latestSubmissionId(interviewId: string): string | null {
      const r = db.prepare('SELECT id FROM submissions WHERE interview_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(interviewId);
      return r ? (r.id as string) : null;
    },

    // ---- reviews ----
    insertReview(r: Pick<ReviewRow, 'id' | 'submissionId' | 'dedupKey' | 'model' | 'effort' | 'promptVersion' | 'rubricVersion' | 'schemaVersion' | 'budgetUsd'>, now: string): void {
      db.prepare(`INSERT INTO reviews (id, submission_id, dedup_key, status, model, effort, prompt_version, rubric_version, schema_version, budget_usd, created_at)
                  VALUES (?,?,?,'PENDING',?,?,?,?,?,?,?)`).run(r.id, r.submissionId, r.dedupKey, r.model, r.effort, r.promptVersion, r.rubricVersion, r.schemaVersion, r.budgetUsd, now);
    },
    markRunning(id: string, now: string): boolean {
      return Number(db.prepare(`UPDATE reviews SET status='RUNNING', started_at=? WHERE id=? AND status='PENDING'`).run(now, id).changes) === 1;
    },
    /** Terminal states are final: only PENDING/RUNNING reviews can be finished. */
    finishReview(id: string, f: ReviewFinish): boolean {
      const r = db.prepare(`UPDATE reviews SET status=?, completed_at=?, report=?, score=?, verdict=?, usage=?, cost_usd=?, cost_kind=?,
                            models_reported=?, restrictions_verified=?, error_code=?, error_message=?
                            WHERE id=? AND status IN ('PENDING','RUNNING')`)
        .run(f.status, f.completedAt, j(f.report), f.score ?? null, f.verdict ?? null, j(f.usage), f.costUsd ?? null, f.costKind ?? 'unknown',
          j(f.modelsReported), f.restrictionsVerified === undefined || f.restrictionsVerified === null ? null : f.restrictionsVerified ? 1 : 0,
          f.errorCode ?? null, f.errorMessage ?? null, id);
      return Number(r.changes) === 1;
    },
    markInterrupted(now: string): number {
      return Number(db.prepare(`UPDATE reviews SET status='INTERRUPTED', completed_at=?, error_code='INTERRUPTED',
        error_message='The application stopped while this review was unfinished. Usage may have been incurred; it was not retried automatically.'
        WHERE status IN ('PENDING','RUNNING')`).run(now).changes);
    },
    getReview(id: string): ReviewRow | null {
      const r = db.prepare('SELECT * FROM reviews WHERE id = ?').get(id);
      return r ? toReview(r) : null;
    },
    getActiveReview(): ReviewRow | null {
      const r = db.prepare(`SELECT * FROM reviews WHERE status IN ('PENDING','RUNNING')`).get();
      return r ? toReview(r) : null;
    },
    /** Latest review with this key that is live or completed (the dedup match). */
    findLiveReview(key: string): ReviewRow | null {
      const r = db.prepare(`SELECT * FROM reviews WHERE dedup_key = ? AND status IN ('PENDING','RUNNING','COMPLETED') LIMIT 1`).get(key);
      return r ? toReview(r) : null;
    },
    latestReviewForKey(key: string): ReviewRow | null {
      const r = db.prepare('SELECT * FROM reviews WHERE dedup_key = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(key);
      return r ? toReview(r) : null;
    },
    latestReviewForInterview(interviewId: string): ReviewRow | null {
      const r = db.prepare(`SELECT r.* FROM reviews r JOIN submissions s ON s.id = r.submission_id
                            WHERE s.interview_id = ? ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1`).get(interviewId);
      return r ? toReview(r) : null;
    },

    // ---- trainer ----
    trainerAuthorized(interviewId: string): boolean {
      return !!db.prepare('SELECT 1 AS x FROM trainer_auth WHERE interview_id = ?').get(interviewId);
    },
    setTrainerAuthorized(interviewId: string, on: boolean, now: string): void {
      if (on) db.prepare('INSERT OR IGNORE INTO trainer_auth (interview_id, authorized_at) VALUES (?, ?)').run(interviewId, now);
      else db.prepare('DELETE FROM trainer_auth WHERE interview_id = ?').run(interviewId);
    },
    insertTrainer(t: TrainerInsert, now: string): void {
      db.prepare(`INSERT INTO trainer_interactions (id, interview_id, action, status, dedup_key, draft_hash, topic, depth, parent_id, elapsed_ms, budget_usd, model, effort, prompt_version, schema_version, created_at)
                  VALUES (?,?,?,'PENDING',?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(t.id, t.interviewId, t.action, t.dedupKey, t.draftHash, t.topic, t.depth, t.parentId, Math.round(t.elapsedMs), t.budgetUsd, t.model, t.effort, t.promptVersion, t.schemaVersion, now);
    },
    markTrainerRunning(id: string, now: string): boolean {
      return Number(db.prepare(`UPDATE trainer_interactions SET status='RUNNING', started_at=? WHERE id=? AND status='PENDING'`).run(now, id).changes) === 1;
    },
    finishTrainer(id: string, f: TrainerFinish): boolean {
      const r = db.prepare(`UPDATE trainer_interactions SET status=?, completed_at=?, response=?, usage=?, cost_usd=?, cost_kind=?, models_reported=?, error_code=?, error_message=?
                            WHERE id=? AND status IN ('PENDING','RUNNING')`)
        .run(f.status, f.completedAt, j(f.response), j(f.usage), f.costUsd ?? null, f.costKind ?? 'unknown', j(f.modelsReported), f.errorCode ?? null, f.errorMessage ?? null, id);
      return Number(r.changes) === 1;
    },
    markTrainerInterrupted(now: string): number {
      return Number(db.prepare(`UPDATE trainer_interactions SET status='INTERRUPTED', completed_at=?, error_code='INTERRUPTED',
        error_message='The application stopped while this request was unfinished. Usage may have been incurred; it was not retried automatically.'
        WHERE status IN ('PENDING','RUNNING')`).run(now).changes);
    },
    getTrainer(id: string): TrainerRow | null {
      const r = db.prepare('SELECT * FROM trainer_interactions WHERE id = ?').get(id);
      return r ? toTrainer(r) : null;
    },
    activeTrainer(): TrainerRow | null {
      const r = db.prepare(`SELECT * FROM trainer_interactions WHERE status IN ('PENDING','RUNNING')`).get();
      return r ? toTrainer(r) : null;
    },
    findLiveTrainer(key: string): TrainerRow | null {
      const r = db.prepare(`SELECT * FROM trainer_interactions WHERE dedup_key = ? AND status IN ('PENDING','RUNNING','COMPLETED') LIMIT 1`).get(key);
      return r ? toTrainer(r) : null;
    },
    listTrainer(interviewId: string): TrainerRow[] {
      return db.prepare('SELECT * FROM trainer_interactions WHERE interview_id = ? ORDER BY created_at, rowid').all(interviewId).map(toTrainer);
    },
    reviewerCosts(interviewId: string): { usd: number | null }[] {
      return db.prepare(`SELECT r.cost_usd AS usd FROM reviews r JOIN submissions s ON s.id = r.submission_id WHERE s.interview_id = ? AND r.status = 'COMPLETED'`)
        .all(interviewId).map((r) => ({ usd: (r.usd as number | null) ?? null }));
    },

    /**
     * Read-only slice of the existing records the Progress dashboard derives from. Selects only small columns
     * (never PNG blobs or full reports) and is tolerant of malformed JSON in a single row.
     */
    progressRecords(): ProgressRecords {
      const str = (v: unknown) => (typeof v === 'string' ? v : null);
      const interviews = db.prepare(`
        SELECT i.id, i.question_id, i.created_at, i.updated_at,
          CASE WHEN json_valid(i.elements) THEN EXISTS (SELECT 1 FROM json_each(i.elements) e WHERE COALESCE(json_extract(e.value, '$.isDeleted'), 0) = 0 AND COALESCE(json_extract(e.value, '$.customData.source'), '') <> 'arena') ELSE 0 END AS has_drawing,
          (SELECT COUNT(*) FROM submissions s WHERE s.interview_id = i.id) AS submission_count,
          (SELECT COUNT(*) FROM trainer_interactions t WHERE t.interview_id = i.id AND t.status = 'COMPLETED') AS assisted
        FROM interviews i`).all().map((r) => ({
        id: r.id as string, questionId: r.question_id as string, createdAt: r.created_at as string, updatedAt: r.updated_at as string,
        hasDrawing: Number(r.has_drawing) === 1, submissionCount: Number(r.submission_count), assistedInteractions: Number(r.assisted),
      }));
      const submissions = db.prepare(`
        SELECT id, interview_id, created_at,
          CASE WHEN json_valid(metadata_json) THEN json_extract(metadata_json, '$.assistance.classification') END AS assistance,
          CASE WHEN json_valid(metadata_json) THEN json_extract(metadata_json, '$.assistance.hintsUsed') END AS hints
        FROM submissions`).all().map((r) => ({
        id: r.id as string, interviewId: r.interview_id as string, createdAt: r.created_at as string,
        assistance: r.assistance === 'assisted' || r.assistance === 'independent' ? r.assistance : null,
        hintsUsed: typeof r.hints === 'number' ? r.hints : null,
      } satisfies ProgressRecords['submissions'][number]));
      const evaluations = db.prepare(`
        SELECT r.id, r.submission_id, s.interview_id, r.created_at, r.completed_at, r.score, r.verdict, r.rubric_version,
          CASE WHEN json_valid(r.report) THEN json_extract(r.report, '$.executiveSummary.overallAssessment') END AS summary,
          CASE WHEN json_valid(r.report) THEN json_extract(r.report, '$.categoryScores') END AS cats
        FROM reviews r JOIN submissions s ON s.id = r.submission_id WHERE r.status = 'COMPLETED'`).all().map((r) => {
        let dims: ProgressRecords['evaluations'][number]['dimensions'] = null;
        try { if (typeof r.cats === 'string') dims = (JSON.parse(r.cats) as { id: string; score: number | null; applicable: boolean }[]).map((c) => ({ id: c.id, score: c.score, applicable: c.applicable })); } catch { dims = null; }
        return {
          id: r.id as string, submissionId: r.submission_id as string, interviewId: r.interview_id as string, createdAt: r.created_at as string,
          completedAt: str(r.completed_at), score: typeof r.score === 'number' ? r.score : null, verdict: str(r.verdict),
          rubricVersion: r.rubric_version as string, summary: str(r.summary), dimensions: dims,
        };
      });
      const questions = db.prepare('SELECT id, title, category, difficulty FROM questions').all()
        .map((r) => ({ id: r.id as string, title: r.title as string, category: r.category as string, difficulty: r.difficulty as string }));
      return { interviews, submissions, evaluations, questions };
    },

    getSubmission(id: string): SubmissionRow | null {
      const r = db.prepare('SELECT * FROM submissions WHERE id = ?').get(id);
      return r ? {
        id: r.id as string, interviewId: r.interview_id as string, contentHash: r.content_hash as string, createdAt: r.created_at as string,
        png: r.design_png as Uint8Array, excalidraw: r.design_excalidraw as string, context: r.context_json as string, metadata: r.metadata_json as string,
      } : null;
    },
  };
  return api;
}
export type Db = ReturnType<typeof openDb>;
