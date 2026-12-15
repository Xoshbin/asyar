import { shellService } from '../shell/shellService.svelte';
import { feedbackService } from '../feedback/feedbackService.svelte';
import { scriptsManager } from './scriptsManager.svelte';

const SCRIPTS_EXTENSION_ID = 'org.asyar.scripts';

export async function dispatchScriptCommand(
  dynamicId: string,
  args: Record<string, unknown> | undefined,
): Promise<void> {
  const script = scriptsManager.getScriptByDynamicId(dynamicId);
  if (!script) {
    feedbackService.report({
      kind: 'action_failed',
      severity: 'warning',
      retryable: false,
      source: 'frontend',
      context: { message: `script ${dynamicId} not found` },
    });
    return;
  }

  const maybeEnvelope =
    args &&
    typeof args === 'object' &&
    'arguments' in args &&
    typeof (args as { arguments?: unknown }).arguments === 'object' &&
    (args as { arguments?: unknown }).arguments !== null &&
    !Array.isArray((args as { arguments?: unknown }).arguments)
      ? (args as { arguments: Record<string, unknown> }).arguments
      : undefined;
  const argMap = maybeEnvelope ?? args ?? {};

  const argsArray = script.header.arguments.map((argSpec) => {
    const value = (argMap as Record<string, unknown>)[argSpec.name];
    return value !== undefined && value !== null ? String(value) : '';
  });

  const spawnId = crypto.randomUUID();
  const subjectId = `cmd_scripts_dyn_${dynamicId}`;
  const label = script.displayName;
  await shellService.spawn(
    SCRIPTS_EXTENSION_ID,
    script.absolutePath,
    argsArray,
    spawnId,
    undefined,
    subjectId,
    label,
    undefined,
    script.header.mode === 'silent',
  );
}
