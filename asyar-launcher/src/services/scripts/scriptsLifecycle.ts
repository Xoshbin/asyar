import { registerBuiltinDynamicDispatcher } from '../extension/builtinDynamicDispatchers';
import { dispatchScriptCommand } from './dispatch';
import { scriptsManager } from './scriptsManager.svelte';

const SCRIPTS_EXTENSION_ID = 'scripts';

/** Register the host dynamic script dispatcher and start watching script directories. */
export async function initScriptsHost(): Promise<void> {
  registerBuiltinDynamicDispatcher(SCRIPTS_EXTENSION_ID, dispatchScriptCommand);
  await scriptsManager.start();
}
