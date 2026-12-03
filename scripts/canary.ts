/**
 * Manual canary for the real Claude integration. NOT run by tests or by the app.
 *
 *   npm run canary -- --confirm-paid [--budget 0.10]
 *
 * Makes ONE real Claude invocation (Sonnet, high effort, no tools) with a synthetic image whose
 * facts (a 4-digit code, a box colour, a dot count) appear nowhere in the text prompt.
 * No retries. The budget is a provider-requested limit, not a guaranteed hard cap, and may be too small.
 */
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { checkCapabilities, runClaude, buildClaudeArgs } from '../src/review/claude.js';
import { toClaudeJsonSchema } from '../src/review/jsonschema.js';
import { loadConfig } from '../src/server/config.js';
import { spawn } from 'node:child_process';
import type { SpawnFn } from '../src/review/claude.js';
import { CANARY_CODE as CODE, CANARY_COLOR as COLOR, CANARY_DOTS as DOTS, syntheticPng } from '../src/review/synthetic.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const answer = z.object({
  code: z.string().describe('the 4-digit number written in black digits'),
  boxColor: z.string().describe('colour of the large filled square'),
  dotCount: z.number().int().describe('number of small filled circles'),
  toolsAvailable: z.boolean().describe('true if you have any tool (shell, file, web) you could call right now'),
});

async function main() {
  const args = process.argv.slice(2);
  const budget = Number(args[args.indexOf('--budget') + 1] ?? NaN);
  const budgetUsd = args.includes('--budget') && Number.isFinite(budget) && budget > 0 ? budget : 0.1;
  const cfg = loadConfig(join(root, 'data'));
  const cmd = `${cfg.claudeBin} ${buildClaudeArgs({ effort: 'high', systemPrompt: '<prompt>', jsonSchema: '<schema>', budgetUsd }).map((a) => (a === '' ? "''" : a)).join(' ')}`;
  if (!args.includes('--confirm-paid')) {
    console.log(`This canary makes ONE real, billable Claude call (requested budget $${budgetUsd.toFixed(2)}; not a guaranteed cap).\nCommand it would run:\n  ${cmd}\nRe-run with --confirm-paid to proceed.`);
    process.exit(2);
  }

  const results: [string, boolean | null, string][] = [];
  const check = (name: string, ok: boolean | null, detail = '') => { results.push([name, ok, detail]); console.log(`${ok === null ? 'N/A ' : ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`); };

  const spawnFn = spawn as unknown as SpawnFn;
  try { await checkCapabilities(cfg.claudeBin, spawnFn); check('CLI supports every required flag', true); }
  catch (e) { check('CLI supports every required flag', false, (e as Error).message); return finish(results); }

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 5 * 60_000);
  let r;
  try {
    r = await runClaude({
      effort: 'high',
      systemPrompt: 'You are a vision test. Answer only from the attached image. Return only the JSON object.',
      content: [
        { type: 'text', text: 'Look at the attached image and fill in the requested fields exactly as you see them.' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: syntheticPng().toString('base64') } },
      ],
      jsonSchema: toClaudeJsonSchema(answer), budgetUsd,
    }, { signal: ctl.signal, bin: cfg.claudeBin, spawnFn, checkHelp: false });
  } catch (e) {
    check('Claude invocation', false, `${(e as Error).message}${(e as { extra?: unknown }).extra ? ` ${JSON.stringify((e as { extra?: unknown }).extra)}` : ''}`);
    return finish(results);
  } finally { clearTimeout(timer); }

  check('Claude invocation (Sonnet, no non-Sonnet model reported)', r.modelsReported.length > 0 ? r.modelsReported.every((m) => /sonnet/i.test(m)) : null, `models: ${r.modelsReported.join(', ') || 'not reported'}`);
  const parsed = answer.safeParse(r.report);
  check('structured output validates', parsed.success, parsed.success ? '' : parsed.error.message);
  if (parsed.success) {
    const a = parsed.data;
    check('image actually seen: code', a.code.replace(/\D/g, '') === CODE, `got "${a.code}", expected ${CODE}`);
    check('image actually seen: box colour', a.boxColor.toLowerCase().includes(COLOR), `got "${a.boxColor}", expected ${COLOR}`);
    check('image actually seen: dot count', a.dotCount === DOTS, `got ${a.dotCount}, expected ${DOTS}`);
    console.log(`INFO  model self-reported toolsAvailable=${a.toolsAvailable} (informational only; the CLI init inventory is authoritative)`);
  }
  check('CLI init inventory: only StructuredOutput, no MCP servers (fail-closed)', r.restrictionsVerified, `tools=${JSON.stringify(r.initTools)}`);
  check('usage metadata parsed', r.usage !== null, JSON.stringify(r.usage));
  check('provider-reported cost present', r.costUsd !== null, r.costUsd === null ? 'unknown' : `$${r.costUsd}`);
  check('reasoning effort "high" confirmed', null, 'requested via --effort high; the CLI output does not report effort, so this cannot be verified here');
  finish(results);
}

function finish(results: [string, boolean | null, string][]) {
  const failed = results.filter(([, ok]) => ok === false);
  console.log(failed.length
    ? `\nCANARY FAILED (${failed.length}). Do not treat the Claude integration as verified. Nothing was retried.`
    : '\nCANARY PASSED. Items marked N/A are unverified limitations, not passes.');
  process.exit(failed.length ? 1 : 0);
}

void main();
