import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { SubmissionRow } from './db.js';
import { sha256 } from './submission.js';

const filesOf = (s: SubmissionRow): Record<string, string | Uint8Array> => ({
  'design.png': s.png, 'design.excalidraw': s.excalidraw, 'context.json': s.context, 'metadata.json': s.metadata,
});

/**
 * Makes data/submissions/<id>/ match the authoritative DB row: writes missing files and repairs
 * ones whose content differs. Never creates a submission. Files are read-only copies.
 */
export function ensureMirror(dataDir: string, s: SubmissionRow): string {
  const dir = join(dataDir, 'submissions', s.id);
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, 0o755);
  for (const [name, data] of Object.entries(filesOf(s))) {
    const p = join(dir, name);
    const want = sha256(data);
    if (existsSync(p) && sha256(readFileSync(p)) === want) continue;
    rmSync(p, { force: true });
    writeFileSync(p, data, { mode: 0o444 });
  }
  chmodSync(dir, 0o555);
  return dir;
}
