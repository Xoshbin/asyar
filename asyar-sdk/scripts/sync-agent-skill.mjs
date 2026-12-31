import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const sdkRoot = resolve(__dirname, '..');
const sourceDir = resolve(
  sdkRoot,
  '../asyar-launcher/src/services/extBuilder/ai-builder/capabilitySpec',
);
const targetDir = resolve(sdkRoot, 'skills/asyar-extension/references');

mkdirSync(targetDir, { recursive: true });
for (const file of ['asyar-authoring.md', 'capabilities.json']) {
  copyFileSync(resolve(sourceDir, file), resolve(targetDir, file));
}

console.log(`Synced agent skill references -> ${targetDir}`);
