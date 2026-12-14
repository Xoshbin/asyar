#!/usr/bin/env node
/**
 * Stage default first-party Tier 2 extensions (.asyar packages) into
 * `asyar-launcher/src-tauri/resources/default-extensions/` for bundling.
 *
 * Looks for the sibling `asyar-extensions` repository (or `ASYAR_EXTENSIONS_DIR`).
 * When the repository is absent (e.g. standalone PR CI), exits 0 without failing
 * unless `--require` is passed.
 *
 * Usage:
 *   node scripts/stage-default-extensions.mjs [--build] [--require]
 */
import { execFileSync } from 'child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');
const launcherDir = resolve(root, 'asyar-launcher');
const stagingDir = resolve(launcherDir, 'src-tauri', 'resources', 'default-extensions');
const zipLibPath = resolve(root, 'asyar-sdk', 'dist', 'cli', 'lib', 'zip.js');

const DEFAULT_EXTENSION_DIRS = [
  'clipboard-history',
  'notes',
  'window-layouts',
  'snippets',
  'portals',
  'raycast-import',
  'scripts',
  'url-opener',
  'usage-stats',
  'create-extension',
];

const args = new Set(process.argv.slice(2));
const shouldBuild = args.has('--build');
const requireRepo = args.has('--require');

const extensionsRepo = process.env.ASYAR_EXTENSIONS_DIR
  ? resolve(process.env.ASYAR_EXTENSIONS_DIR)
  : resolve(root, '..', 'asyar-extensions');

if (!existsSync(extensionsRepo)) {
  const msg = `asyar-extensions repo not found at ${extensionsRepo}; skipping default-extensions staging.`;
  if (requireRepo) {
    console.error(`✗ ${msg}`);
    process.exit(1);
  }
  console.log(`ℹ ${msg}`);
  process.exit(0);
}

if (!existsSync(zipLibPath)) {
  console.error(
    `✗ asyar-sdk CLI lib not found at ${zipLibPath}. Run \`pnpm --filter asyar-sdk run build:cli\` first.`,
  );
  process.exit(1);
}

const { packageExtension } = await import(pathToFileURL(zipLibPath).href);

if (existsSync(stagingDir)) {
  for (const entry of readdirSync(stagingDir)) {
    if (entry.endsWith('.asyar')) {
      rmSync(resolve(stagingDir, entry), { force: true });
    }
  }
}
mkdirSync(stagingDir, { recursive: true });

let stagedCount = 0;
for (const name of DEFAULT_EXTENSION_DIRS) {
  const extDir = resolve(extensionsRepo, 'extensions', name);
  if (!existsSync(extDir)) {
    if (requireRepo) {
      console.error(`✗ Missing required default extension directory: ${extDir}`);
      process.exit(1);
    }
    console.warn(`⚠ Skipping missing default extension directory: ${extDir}`);
    continue;
  }

  const distDir = resolve(extDir, 'dist');
  if (shouldBuild || !existsSync(distDir)) {
    console.log(`Building ${name}...`);
    execFileSync('pnpm', ['build'], {
      cwd: extDir,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
  }

  const manifest = JSON.parse(readFileSync(resolve(extDir, 'manifest.json'), 'utf-8'));
  const isTheme = manifest.type === 'theme';
  const result = packageExtension(extDir, manifest.id, manifest.version, isTheme);
  const destPath = resolve(stagingDir, `${manifest.id}-${manifest.version}.asyar`);
  try {
    copyFileSync(result.zipPath, destPath);
  } finally {
    rmSync(result.zipPath, { force: true });
  }
  console.log(`✓ Staged ${manifest.id}-${manifest.version}.asyar (${result.sizeBytes} bytes)`);
  stagedCount += 1;
}

if (requireRepo && stagedCount === 0) {
  console.error('✗ No default extensions were staged.');
  process.exit(1);
}

console.log(`✓ Staged ${stagedCount} default extension package(s) in ${stagingDir}`);
