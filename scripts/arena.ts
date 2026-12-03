import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../src/server/app.js';

const HOST = '127.0.0.1';
const PORT = 4317;
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = join(root, 'dist', 'web');

function checkNode(): void {
  const [maj = 0, min = 0] = process.versions.node.split('.').map(Number);
  if (maj < 22 || (maj === 22 && min < 12)) {
    console.error(`Node >= 22.12 required (found ${process.versions.node}).`);
    process.exit(1);
  }
}

function newestMtime(path: string): number {
  if (!existsSync(path)) return 0;
  const st = statSync(path);
  if (!st.isDirectory()) return st.mtimeMs;
  return Math.max(0, ...readdirSync(path).map((n) => newestMtime(join(path, n))));
}

function needsBuild(): boolean {
  const out = join(distDir, 'index.html');
  if (!existsSync(out)) return true;
  const built = statSync(out).mtimeMs;
  return ['src/web', 'index.html', 'vite.config.ts', 'package.json'].some((p) => newestMtime(join(root, p)) > built);
}

function openBrowser(url: string): void {
  let cmd: string;
  let args: string[];
  if (process.platform === 'darwin') { cmd = 'open'; args = [url]; }
  else if (process.platform === 'win32') { cmd = 'rundll32'; args = ['url.dll,FileProtocolHandler', url]; }
  else { cmd = 'xdg-open'; args = [url]; }
  const child = spawn(cmd, args, { stdio: 'ignore', detached: true, shell: false });
  child.on('error', () => console.log(`Could not open a browser; visit ${url}`));
  child.unref();
}

async function main(): Promise<void> {
  checkNode();
  if (needsBuild()) {
    console.log('Building web app...');
    const viteBin = join(root, 'node_modules', 'vite', 'bin', 'vite.js');
    const r = spawnSync(process.execPath, [viteBin, 'build'], { cwd: root, stdio: 'inherit', shell: false });
    if (r.status !== 0) { console.error('vite build failed (did you run npm install?).'); process.exit(1); }
  }
  const app = await buildApp({ staticDir: distDir, dataDir: join(root, 'data') });
  try {
    await app.listen({ host: HOST, port: PORT });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      console.error(`Port ${PORT} on ${HOST} is already in use. Stop the other process and retry.`);
    } else console.error(e);
    process.exit(1);
  }
  const url = `http://${HOST}:${PORT}`;
  console.log(`HLD Arena running at ${url}`);
  if (process.env.ARENA_NO_OPEN !== '1') openBrowser(url);

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

void main();
