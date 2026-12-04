export type BuilderEngine = 'anthropic' | 'openai' | 'google' | 'openrouter' | 'ollama' | 'custom';

export type BuilderMode = 'api' | 'cli';

export interface BuilderProviderConfig {
  engine: BuilderEngine;
  mode: BuilderMode;
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  openAiApiMode?: 'responses' | 'chat-completions';
  cliPath?: string;
}

const VALID_ENGINES = new Set<BuilderEngine>([
  'anthropic',
  'openai',
  'google',
  'openrouter',
  'ollama',
  'custom',
]);

/** Reads the builder's AI provider configuration from environment variables. */
export function readProviderConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): BuilderProviderConfig {
  const rawEngine = env.ASYAR_BUILDER_ENGINE?.trim().toLowerCase() ?? 'anthropic';
  const engine: BuilderEngine = VALID_ENGINES.has(rawEngine as BuilderEngine)
    ? (rawEngine as BuilderEngine)
    : 'anthropic';

  const rawMode = env.ASYAR_BUILDER_MODE?.trim().toLowerCase();
  const mode: BuilderMode = rawMode === 'cli' ? 'cli' : 'api';

  const apiKey =
    env.ASYAR_BUILDER_API_KEY?.trim() ||
    (engine === 'anthropic' ? env.ANTHROPIC_API_KEY?.trim() : undefined) ||
    undefined;

  const model = env.ASYAR_BUILDER_MODEL?.trim() || undefined;
  const baseUrl = env.ASYAR_BUILDER_BASE_URL?.trim() || undefined;
  const rawOpenAiMode = env.ASYAR_BUILDER_OPENAI_API_MODE?.trim();
  const openAiApiMode =
    rawOpenAiMode === 'responses' || rawOpenAiMode === 'chat-completions'
      ? rawOpenAiMode
      : undefined;
  const cliPath = env.ASYAR_BUILDER_CLI_PATH?.trim() || undefined;

  return {
    engine,
    mode,
    apiKey,
    model,
    baseUrl,
    openAiApiMode,
    cliPath,
  };
}

/** Validates required credentials or CLI paths for the selected provider mode. */
export function validateProviderConfig(cfg: BuilderProviderConfig): string | null {
  if (cfg.mode === 'cli') {
    if (cfg.engine === 'openai' || cfg.engine === 'google') {
      if (!cfg.cliPath || cfg.cliPath.trim().length === 0) {
        return `CLI binary path is missing for ${cfg.engine} CLI mode`;
      }
    }
    return null;
  }

  if (
    cfg.engine === 'anthropic' ||
    cfg.engine === 'openai' ||
    cfg.engine === 'google' ||
    cfg.engine === 'openrouter'
  ) {
    if (!cfg.apiKey || cfg.apiKey.trim().length === 0) {
      return `API key missing for ${cfg.engine}`;
    }
  }

  return null;
}
