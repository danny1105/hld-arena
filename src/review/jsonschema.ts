import { z } from 'zod';

const DRAFT_07 = 'http://json-schema.org/draft-07/schema#';

/**
 * JSON Schema for `claude --json-schema`. The CLI's validator only knows Draft-07, while Zod 4
 * defaults to Draft 2020-12, so the dialect is converted by Zod (not just relabelled).
 * Runtime validation still uses the Zod schema itself.
 */
export function toClaudeJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const out = z.toJSONSchema(schema, { target: 'draft-07' }) as Record<string, unknown>;
  assertDraft07(out);
  return out;
}

/** Fails loudly if anything that Draft-07 validators cannot resolve slipped in. */
export function assertDraft07(schema: unknown): void {
  const s = schema as Record<string, unknown>;
  if (s.$schema !== DRAFT_07) throw new Error(`JSON Schema must declare ${DRAFT_07}, got ${String(s.$schema)}`);
  const text = JSON.stringify(schema);
  const bad = [/2020-12/, /"\$defs"/, /"\$dynamicRef"/, /"\$anchor"/, /"prefixItems"/, /"\$ref":"#\/\$defs\//].find((r) => r.test(text));
  if (bad) throw new Error(`JSON Schema contains Draft 2020-12 construct ${bad}`);
}
