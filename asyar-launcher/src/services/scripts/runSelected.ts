import { scriptsManager } from './scriptsManager.svelte';
import { dispatchScriptCommand } from './dispatch';

type EnterArgumentsFn = (objectId: string) => Promise<boolean>;

let enterArgumentsHandler: EnterArgumentsFn | null = null;

/** Wire the argument-entry prompter from the composition root to avoid a
 *  singleton import cycle back to extensionManager/buildServiceRegistry. */
export function registerScriptArgumentPrompter(fn: EnterArgumentsFn): void {
  enterArgumentsHandler = fn;
}

/** Run a script by dynamicId, prompting for arguments first when the script
 *  declares any and none were provided. */
export async function runScriptById(
  dynamicId: string,
  args?: Record<string, unknown>,
): Promise<void> {
  const script = scriptsManager.getScriptByDynamicId(dynamicId);
  if (script && args === undefined && script.header.arguments.length > 0 && enterArgumentsHandler) {
    const entered = await enterArgumentsHandler(`cmd_scripts_dyn_${script.dynamicId}`);
    if (entered) return;
  }
  await dispatchScriptCommand(dynamicId, args);
}
