import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/**
 * Renders an icon PNG for every named OSRS item and copies them into data/item-icons/, for
 * routes/items.ts (`GET /items/:id/icon`) to serve.
 *
 * This is an offline maintenance step, not something the live server (or the Docker image build)
 * ever runs itself: `.github/workflows/render-item-icons.yml` runs it on a schedule and publishes
 * the result as the "item-icons-latest" GitHub Release asset, which the Dockerfile fetches
 * pre-rendered (see that workflow + scripts/item-icons/README.md for why this moved out of the
 * image build). Trimmed port of RuneProfile's scripts/ts-scripts/sync-item-icons.ts +
 * lib/openrs2.ts — cache download -> Java render -> copy, no R2/CDN upload, diffing, or
 * sprite-atlas compositing (see scripts/item-icons/README.md for what else was dropped and why).
 * Icons are rendered to match RuneProfile's own (quantity 10000 + its quantities.json overrides,
 * so stackable items show their full-stack sprite variant) rather than a bare single unit.
 *
 * Usage:
 *   npm run render-item-icons                          # latest live cache from OpenRS2
 *   npm run render-item-icons -- --cache-dir <path>     # skip download, render from an existing disk store
 *   npm run render-item-icons -- --ids 995,4151         # only these item IDs (fast smoke test)
 *
 * Requires a JDK (11+, on PATH or via JAVA_HOME).
 */

const OPENRS2_CACHES_URL = 'https://archive.openrs2.org/caches.json';

const RENDERER_DIR = path.resolve(__dirname, 'item-icons');
const WORK_DIR = path.join(RENDERER_DIR, 'work');
const OUT_DIR = path.resolve(__dirname, '..', 'data', 'item-icons');

const argValue = (flag: string): string | null => {
  const index = process.argv.indexOf(flag);
  return index === -1 ? null : process.argv[index + 1] ?? null;
};
const cacheDirArg = argValue('--cache-dir');
const idsArg = argValue('--ids');

interface Openrs2Cache {
  id: number;
  scope: string;
  timestamp: string;
}

// OpenRS2 and the cache download are the two network calls flaky enough in practice to be worth
// retrying on their own (observed failure: a mid-transfer socket reset on the ~180MB disk.zip) —
// everything downstream (Gradle, the renderer itself) is local and doesn't need this.
async function withRetry<T>(label: string, fn: () => Promise<T>, attempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        const delayMs = 2 ** attempt * 1000; // 2s, 4s, ...
        const message = error instanceof Error ? error.message : String(error);
        console.warn(`${label} failed (attempt ${attempt}/${attempts}): ${message}. Retrying in ${delayMs / 1000}s...`);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastError;
}

// The OpenRS2 archive (https://archive.openrs2.org) mirrors every OSRS cache straight from
// Jagex's JS5 servers, within minutes of a game update.
async function resolveLatestCache(): Promise<Openrs2Cache> {
  return withRetry('Fetching OpenRS2 caches.json', async () => {
    const response = await fetch(OPENRS2_CACHES_URL);
    if (!response.ok) {
      throw new Error(`OpenRS2 caches.json returned ${response.status}`);
    }
    const caches: Array<{
      id: number;
      scope: string;
      game: string;
      environment: string;
      language: string;
      timestamp: string | null;
      disk_store_valid: boolean;
    }> = await response.json();

    const latest = caches
      .filter((c) => c.game === 'oldschool' && c.environment === 'live' && c.language === 'en' && c.disk_store_valid && c.timestamp)
      .sort((a, b) => new Date(b.timestamp as string).getTime() - new Date(a.timestamp as string).getTime())[0];
    if (!latest) {
      throw new Error('No valid live oldschool cache found on OpenRS2.');
    }
    return { id: latest.id, scope: latest.scope, timestamp: latest.timestamp as string };
  });
}

// Downloads and extracts a cache's disk store into destDir; returns the directory containing
// main_file_cache.dat2 (+ .idx files).
async function downloadCache(cache: Openrs2Cache, destDir: string): Promise<string> {
  rmSync(destDir, { recursive: true, force: true });
  mkdirSync(destDir, { recursive: true });

  const zipPath = path.join(destDir, 'disk.zip');
  const downloadUrl = `https://archive.openrs2.org/caches/${cache.scope}/${cache.id}/disk.zip`;
  console.log(`Downloading ${downloadUrl}...`);
  await withRetry(`Downloading cache ${cache.id}`, async () => {
    const download = await fetch(downloadUrl);
    if (!download.ok || !download.body) {
      throw new Error(`Cache download returned ${download.status}`);
    }
    await pipeline(Readable.fromWeb(download.body as never), createWriteStream(zipPath));
  });

  mkdirSync(destDir, { recursive: true });
  // Windows has no unzip, but its bundled tar reads zip files (GNU tar on Linux does not).
  if (process.platform === 'win32') execFileSync('tar', ['-xf', zipPath, '-C', destDir]);
  else execFileSync('unzip', ['-oq', zipPath, '-d', destDir]);
  const cacheDir = path.join(destDir, 'cache');
  if (!existsSync(path.join(cacheDir, 'main_file_cache.dat2'))) {
    throw new Error(`Extracted cache not found at ${cacheDir}`);
  }
  return cacheDir;
}

// Runs the Java renderer (scripts/item-icons) against a disk store; returns the directory it
// wrote {itemId}.png files to.
function renderIcons(cacheDir: string): string {
  const outDir = path.join(WORK_DIR, 'icons');
  const quantitiesPath = path.join(RENDERER_DIR, 'quantities.json');
  const rendererArgs = idsArg
    ? `${cacheDir} ${outDir} ${quantitiesPath} ${idsArg}`
    : `${cacheDir} ${outDir} ${quantitiesPath}`;
  // Gradle's `--args` takes one space-separated string, itself containing multiple app args — on
  // Windows that whole thing has to survive as a single token once `shell: true` (required to exec
  // a .bat at all) naively re-joins our argv with spaces, so it's quoted here ourselves.
  const argsFlag = process.platform === 'win32' ? `--args="${rendererArgs}"` : `--args=${rendererArgs}`;
  console.log('Rendering item icons...');
  execFileSync(
    process.platform === 'win32' ? '.\\gradlew.bat' : './gradlew',
    ['--no-daemon', '-q', 'run', argsFlag],
    // Windows can't exec a .bat directly without going through a shell.
    { cwd: RENDERER_DIR, stdio: 'inherit', shell: process.platform === 'win32' },
  );
  return outDir;
}

function copyIcons(iconsDir: string): number {
  mkdirSync(OUT_DIR, { recursive: true });
  const files = readdirSync(iconsDir).filter((f) => /^\d+\.png$/.test(f));
  for (const file of files) {
    copyFileSync(path.join(iconsDir, file), path.join(OUT_DIR, file));
  }
  return files.length;
}

async function resolveCacheDir(): Promise<string> {
  if (cacheDirArg) return cacheDirArg;
  console.log('Finding the latest live cache on OpenRS2...');
  const latest = await resolveLatestCache();
  console.log(`Using cache ${latest.id} (${latest.timestamp})`);
  return downloadCache(latest, WORK_DIR);
}

async function main(): Promise<void> {
  const cacheDir = await resolveCacheDir();
  const iconsDir = renderIcons(cacheDir);

  const count = copyIcons(iconsDir);
  if (count === 0) {
    throw new Error(`No rendered icons found in ${iconsDir}`);
  }
  console.log(`Copied ${count} item icon${count === 1 ? '' : 's'} into ${OUT_DIR}`);
}

main().catch((error) => {
  console.error('Error:', error);
  process.exitCode = 1;
});
