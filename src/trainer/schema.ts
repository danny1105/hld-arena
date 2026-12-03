import { z } from 'zod';
import { toClaudeJsonSchema } from '../review/jsonschema.js';
import { MAX_DEPTH, TRAINER_SCHEMA_VERSION, type TrainerAction } from './policy.js';

const str = (max: number) => z.string().trim().min(1).max(max);

/**
 * What the model is asked to produce: only the content it must write. Everything the server already
 * knows (type, depth, schema version, whether deeper guidance exists) is added by the server, which keeps
 * the output short (fewer tokens = faster responses).
 */
export const trainerModelSchema = z.object({
  topic: str(80),
  title: str(100),
  text: str(1200),
  topicAddressed: z.boolean(),
  /** Components in the drawing the hint refers to; omit when none. */
  componentRefs: z.array(str(80)).max(4).optional(),
  /** Only for "Check My Direction". */
  direction: z.object({
    assessment: z.enum(['reasonable', 'needs_reconsideration', 'insufficient_information']),
    positive: str(400).nullable(),
    nextConsideration: str(500),
  }).nullish(),
});
export type TrainerModelOutput = z.infer<typeof trainerModelSchema>;

/** The complete response as stored and shown (model output + server-derived fields). Older rows also carry `explanation`. */
export interface TrainerResponse {
  schemaVersion: string;
  type: TrainerAction;
  topic: string;
  depth: number;
  title: string;
  text: string;
  explanation: string | null;
  componentRefs: string[];
  topicAddressed: boolean;
  deeperAvailable: boolean;
  direction: { assessment: 'reasonable' | 'needs_reconsideration' | 'insufficient_information'; positive: string | null; nextConsideration: string } | null;
}

export const trainerJsonSchema = () => toClaudeJsonSchema(trainerModelSchema);

export class TrainerResponseError extends Error {}

export const wordCount = (s: string | null | undefined) => (s ? s.trim().split(/\s+/).filter(Boolean).length : 0);
// "approximately 40-100 words" for hints, "below approximately 150" for direction checks; small tolerance.
export const HINT_WORDS = { min: 12, max: 120 };
export const DIRECTION_MAX_WORDS = 170;

export interface Expectation { action: TrainerAction; depth: number | null; topic: string | null }

/** Validates the model's output for the requested action and returns the full response with server-derived fields. */
export function validateTrainerResponse(raw: unknown, want: Expectation): TrainerResponse {
  const parsed = trainerModelSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 6).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new TrainerResponseError(`trainer response failed validation: ${issues.join('; ')}`);
  }
  const r = parsed.data;
  const bad = (m: string) => new TrainerResponseError(`trainer response rejected: ${m}`);
  const base = { schemaVersion: TRAINER_SCHEMA_VERSION, type: want.action, topic: r.topic, title: r.title, text: r.text, explanation: null, componentRefs: r.componentRefs ?? [], topicAddressed: r.topicAddressed };

  if (want.action === 'direction') {
    if (!r.direction) throw bad('direction details are required');
    const words = wordCount(r.text) + wordCount(r.direction.positive) + wordCount(r.direction.nextConsideration);
    if (words > DIRECTION_MAX_WORDS) throw bad(`direction response has ${words} words (limit about 150)`);
    return { ...base, depth: 0, deeperAvailable: false, direction: { assessment: r.direction.assessment, positive: r.direction.positive, nextConsideration: r.direction.nextConsideration } };
  }
  if (r.direction) throw bad('hints must not include a direction assessment');
  const depth = want.depth ?? 1;
  if (want.action === 'deeper' && want.topic && r.topic.trim().toLowerCase() !== want.topic.trim().toLowerCase()) {
    throw bad(`deeper hint changed topic from "${want.topic}" to "${r.topic}"`);
  }
  const words = wordCount(r.text);
  if (words < HINT_WORDS.min || words > HINT_WORDS.max) throw bad(`hint has ${words} words (expected about 40-100)`);
  return { ...base, depth, deeperAvailable: depth < MAX_DEPTH, direction: null };
}
