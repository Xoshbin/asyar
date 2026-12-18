import { buildExecCommand, formatShellCommand } from 'asyar-sdk/packageManager';
import { t } from '../../../services/i18n';
import { feedbackService } from '../../../services/feedback/feedbackService.svelte';
import { resolveLauncherPackageManager } from '../packageManagerResolver';
import { openTerminalAt } from './openTerminal';

export const PUBLISH_COMMAND = 'pnpm exec asyar publish';

export async function resolvePublishCommand(extensionDir: string): Promise<string> {
  const isWindows =
    typeof navigator !== 'undefined' && navigator.platform.toLowerCase().includes('win');
  const resolved = await resolveLauncherPackageManager(extensionDir, isWindows);
  if (!resolved) return PUBLISH_COMMAND;
  return formatShellCommand(buildExecCommand(resolved, 'asyar', ['publish']), isWindows);
}

export async function publishExtension(path: string): Promise<void> {
  const ok = await feedbackService.confirmAlert({
    title: t('features.create_extension.ai.publish_title'),
    message: t('features.create_extension.ai.publish_message'),
    confirmText: t('features.create_extension.ai.publish_confirm'),
    cancelText: t('common.cancel'),
  });
  if (!ok) return;
  const cmd = await resolvePublishCommand(path);
  await openTerminalAt(path, cmd);
}
