import { scriptsManager } from './scriptsManager.svelte';
import { dispatchScriptCommand } from './dispatch';
import { commandArgumentsService } from '../search/commandArguments';

/** Run a script by dynamicId, prompting for arguments first when the script
 *  declares any and none were provided. */
export async function runScriptById(
  dynamicId: string,
  args?: Record<string, unknown>,
): Promise<void> {
  const script = scriptsManager.getScriptByDynamicId(dynamicId);
  if (script && args === undefined && script.header.arguments.length > 0) {
    const entered = await commandArgumentsService.enter(`cmd_scripts_dyn_${script.dynamicId}`);
    if (entered) return;
  }
  await dispatchScriptCommand(dynamicId, args);
}
