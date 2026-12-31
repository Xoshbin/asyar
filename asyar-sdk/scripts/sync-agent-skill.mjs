import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const sdkRoot = resolve(__dirname, '..');
const sourceDir = resolve(
  sdkRoot,
  '../asyar-launcher/src/services/extBuilder/ai-builder/capabilitySpec',
);
const manifestSource = resolve(sdkRoot, 'cli/lib/manifest.ts');
const targetDir = resolve(sdkRoot, 'skills/asyar-extension/references');

function extractValidPermissions(manifestPath) {
  const source = readFileSync(manifestPath, 'utf-8');
  const match = source.match(/export const VALID_PERMISSIONS\s*=\s*\[([\s\S]*?)\]\s*as const;/);
  if (!match) {
    throw new Error(`Could not find VALID_PERMISSIONS array in ${manifestPath}`);
  }
  return [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

mkdirSync(targetDir, { recursive: true });
for (const file of ['asyar-authoring.md', 'capabilities.json']) {
  copyFileSync(resolve(sourceDir, file), resolve(targetDir, file));
}

const validPermissions = extractValidPermissions(manifestSource);
writeFileSync(
  resolve(targetDir, 'valid-permissions.json'),
  `${JSON.stringify({ permissions: validPermissions }, null, 2)}\n`,
  'utf-8',
);

console.log(
  `Synced agent skill references (${validPermissions.length} valid permissions) -> ${targetDir}`,
);
