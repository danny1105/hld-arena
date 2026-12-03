import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { assertDraft07, toClaudeJsonSchema } from '../src/review/jsonschema';
import { reportJsonSchema, reportSchema } from '../src/review/schema';
import { buildClaudeArgs } from '../src/review/claude';
import { validReport } from './fixtures';

const DRAFT07 = 'http://json-schema.org/draft-07/schema#';
const refsOf = (s: unknown) => [...JSON.stringify(s).matchAll(/"\$ref":"([^"]*)"/g)].map((m) => m[1]!);
const resolve = (root: unknown, ref: string) => ref.slice(2).split('/').reduce<any>((n, k) => n?.[k], root);

describe('JSON Schema supplied to Claude', () => {
  const schema = reportJsonSchema() as any;

  it('production schema is Draft-07 with no 2020-12 constructs', () => {
    expect(schema.$schema).toBe(DRAFT07);
    expect(JSON.stringify(schema)).not.toMatch(/2020-12|\$defs|prefixItems|\$dynamicRef|\$anchor/);
    expect(() => assertDraft07(schema)).not.toThrow();
  });

  it('keeps structure and constraints: required keys, enums, bounds, nullable score', () => {
    expect(schema.type).toBe('object');
    expect(schema.required).toEqual(expect.arrayContaining(['executiveSummary', 'categoryScores', 'followUpQuestions']));
    expect(schema.properties.schemaVersion).toMatchObject({ const: 'review.v1' });
    expect(schema.properties.followUpQuestions).toMatchObject({ type: 'array', minItems: 5, maxItems: 10 });
    const cat = schema.properties.categoryScores.items;
    expect(cat.properties.id.enum).toHaveLength(9);
    expect(cat.properties.score.type).toEqual(['number', 'null']); // nullable represented in Draft-07
    expect(cat.required).toEqual(expect.arrayContaining(['id', 'applicable', 'score']));
    expect(schema.properties.findings.items.properties.severity.enum).toEqual(['critical', 'high', 'medium', 'low']);
  });

  it('every $ref resolves inside the document (Draft-07 style)', () => {
    for (const ref of refsOf(schema)) expect(resolve(schema, ref)).toBeDefined();
  });

  it('nested/recursive references use #/definitions, not $defs, and resolve', () => {
    type Node = { name: string; children: Node[] };
    const Node: z.ZodType<Node> = z.object({ name: z.string(), children: z.lazy(() => z.array(Node)) });
    const s = toClaudeJsonSchema(z.object({ tree: Node, other: Node.nullable() })) as any;
    const refs = refsOf(s);
    expect(refs.length).toBeGreaterThan(0);
    for (const r of refs) { expect(r).not.toMatch(/\$defs/); expect(resolve(s, r)).toBeDefined(); }
    expect(s.$schema).toBe(DRAFT07);
  });

  it('the schema in the CLI arguments is the Draft-07 one', () => {
    const args = buildClaudeArgs({ effort: 'high', systemPrompt: 's', jsonSchema: reportJsonSchema(), budgetUsd: 0.3 });
    const passed = JSON.parse(args[args.indexOf('--json-schema') + 1]!);
    expect(passed.$schema).toBe(DRAFT07);
    expect(args[args.indexOf('--json-schema') + 1]).not.toContain('2020-12');
  });

  it('rejects a 2020-12 schema', () => {
    expect(() => assertDraft07(z.toJSONSchema(reportSchema))).toThrow(/Draft-07|2020-12/);
    expect(() => assertDraft07({ $schema: DRAFT07, $defs: {} })).toThrow(/2020-12/);
  });

  it('Zod runtime validation is unchanged', () => {
    expect(reportSchema.safeParse(validReport()).success).toBe(true);
    expect(reportSchema.safeParse(validReport({ followUpQuestions: ['a'] })).success).toBe(false);
  });
});
