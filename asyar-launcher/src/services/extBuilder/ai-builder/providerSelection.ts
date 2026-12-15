import type { AiCredentialStatus } from '../../../bindings';
import type { ProviderConfig } from '../../../services/ai/IProviderPlugin';

export interface ReadyBuilderProvider {
  id: string;
  label: string;
  config: ProviderConfig;
  needsClaudeRuntime: boolean;
}

const DEFAULT_NAMES: Record<string, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  google: 'Google Gemini',
  openrouter: 'OpenRouter',
  ollama: 'Ollama',
  custom: 'Custom',
};

function resolvedType(id: string, config: ProviderConfig): string {
  return (config.providerType ?? id).toLowerCase();
}

export function providerNeedsClaudeRuntime(id: string, config: ProviderConfig): boolean {
  const t = resolvedType(id, config);
  return t.startsWith('anthropic') || t.startsWith('claude');
}

function isProviderReady(
  id: string,
  config: ProviderConfig,
  credStatus: AiCredentialStatus,
): boolean {
  if (!config.enabled) return false;
  if (config.connectionMode === 'cli') return true;
  const t = resolvedType(id, config);
  if (t === 'ollama') return true;
  if (t === 'custom') return Boolean(config.baseUrl?.trim());
  return credStatus.providers[id] === 'configured';
}

function formatProviderLabel(id: string, config: ProviderConfig): string {
  const baseName = config.name?.trim() || DEFAULT_NAMES[resolvedType(id, config)] || id;
  if (config.connectionMode === 'cli') {
    return `${baseName} (CLI)`;
  }
  if (config.lastModelId?.trim()) {
    return `${baseName} (${config.lastModelId.trim()})`;
  }
  return baseName;
}

/** Returns all enabled AI providers that have valid credentials or CLI mode configured. */
export function listReadyBuilderProviders(
  providers: Record<string, ProviderConfig> | undefined,
  credStatus: AiCredentialStatus,
): ReadyBuilderProvider[] {
  if (!providers) return [];
  const out: ReadyBuilderProvider[] = [];
  for (const [id, config] of Object.entries(providers)) {
    if (!config || !isProviderReady(id, config, credStatus)) continue;
    out.push({
      id,
      label: formatProviderLabel(id, config),
      config,
      needsClaudeRuntime: providerNeedsClaudeRuntime(id, config),
    });
  }
  return out;
}

/** Picks `defaultAgentId` if ready, otherwise the first ready provider. */
export function pickDefaultBuilderProviderId(
  ready: ReadyBuilderProvider[],
  defaultAgentId?: string | null,
): string | null {
  if (ready.length === 0) return null;
  if (defaultAgentId && ready.some((p) => p.id === defaultAgentId)) {
    return defaultAgentId;
  }
  return ready[0].id;
}
