import {
  checkPathExists,
  registerDevExtension,
  writeTextFileAbsolute,
} from '../../../lib/ipc/commands';
import { scanForSecret, type SecretScanResult } from './secretGuard';
import { buildJobStore } from './buildJobStore.svelte';
import { permissionConsentService } from '../../../services/extension/permissionConsentService.svelte';
import agentsMdTmpl from '../template/AGENTS.md.tmpl?raw';

async function ensureAgentsMd(extPath: string, extensionId: string): Promise<void> {
  try {
    const target = `${extPath}/AGENTS.md`;
    if (await checkPathExists(target)) return;
    const content = agentsMdTmpl
      .replaceAll('{{EXTENSION_NAME}}', extensionId)
      .replaceAll('{{EXTENSION_ID}}', extensionId);
    await writeTextFileAbsolute(target, content);
  } catch (err) {
    console.warn(`[extBuilder] Could not write AGENTS.md for "${extensionId}":`, err);
  }
}

export async function finalizeBuild(path: string, extensionId: string): Promise<SecretScanResult> {
  const secret = buildJobStore.buildSecret;
  if (secret && secret.trim().length > 0) {
    const result = await scanForSecret(path, secret);
    if (result.leaked) return result;
  }
  const registered = await registerDevExtension(extensionId, path);
  if (!registered) {
    throw new Error(`Failed to register dev extension "${extensionId}"`);
  }
  await ensureAgentsMd(path, extensionId);
  const { ExtensionManagerProxy } = await import('asyar-sdk/contracts');
  await new ExtensionManagerProxy().reloadExtensions();
  // Dev extensions get the same consent treatment as store installs; no-op
  // when the built manifest declares no permissions.
  await permissionConsentService.ensureConsent(extensionId, extensionId, 'install');
  return { leaked: false };
}
