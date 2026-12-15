import { agentService } from '../../../built-in-features/agents/agentService.svelte';
import { shortcutService } from '../../../built-in-features/shortcuts/shortcutService';
import { settingsService } from '../../../services/settings/settingsService.svelte';

export async function setUpHiddenCommand(
  modifier: string,
  key: string,
): Promise<{ ok: boolean; error?: string }> {
  let def = agentService.getDefaultAgent();
  if (!def && typeof agentService.init === 'function') {
    await agentService.init();
    def = agentService.getDefaultAgent();
  }
  if (!def) {
    const enabled = Object.entries(settingsService.currentSettings?.ai?.providers ?? {}).find(
      ([, cfg]) => cfg?.enabled === true,
    );
    if (enabled) {
      const [providerId, cfg] = enabled;
      const modelId = cfg?.lastModelId ?? '';
      def =
        typeof agentService.upsertDefaultAgent === 'function'
          ? await agentService.upsertDefaultAgent(providerId, modelId)
          : ({ providerId, modelId } as ReturnType<typeof agentService.getDefaultAgent>);
    }
  }
  if (!def)
    return { ok: false, error: 'No AI provider is connected yet — go back and connect one.' };
  try {
    const agent = await agentService.seedGrammarFixAgent(def.providerId, def.modelId);
    const res = await shortcutService.register(
      `cmd_agents_dyn_${agent.id}`,
      agent.name,
      'command',
      `${modifier}+${key}`,
      undefined,
      'icon:sparkles',
    );
    if (!res.ok) {
      const who = res.conflict ? ` It's already used by "${res.conflict.itemName}".` : '';
      return {
        ok: false,
        error: `Couldn't bind ${modifier}+${key}.${who} Try a different hotkey.`,
      };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
