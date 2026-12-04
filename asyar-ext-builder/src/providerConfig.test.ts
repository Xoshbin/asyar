import { describe, expect, it } from 'bun:test';
import { readProviderConfigFromEnv, validateProviderConfig } from './providerConfig';

describe('readProviderConfigFromEnv', () => {
  it('defaults to anthropic api mode when env vars are unset', () => {
    const cfg = readProviderConfigFromEnv({ ANTHROPIC_API_KEY: 'sk-ant-test' });
    expect(cfg.engine).toBe('anthropic');
    expect(cfg.mode).toBe('api');
    expect(cfg.apiKey).toBe('sk-ant-test');
  });

  it('reads explicit openai cli config', () => {
    const cfg = readProviderConfigFromEnv({
      ASYAR_BUILDER_ENGINE: 'openai',
      ASYAR_BUILDER_MODE: 'cli',
      ASYAR_BUILDER_CLI_PATH: '/opt/homebrew/bin/codex',
      ASYAR_BUILDER_MODEL: 'gpt-5-codex',
    });
    expect(cfg).toEqual({
      engine: 'openai',
      mode: 'cli',
      apiKey: undefined,
      model: 'gpt-5-codex',
      baseUrl: undefined,
      cliPath: '/opt/homebrew/bin/codex',
    });
  });

  it('prefers ASYAR_BUILDER_API_KEY over ANTHROPIC_API_KEY', () => {
    const cfg = readProviderConfigFromEnv({
      ASYAR_BUILDER_ENGINE: 'openrouter',
      ASYAR_BUILDER_MODE: 'api',
      ASYAR_BUILDER_API_KEY: 'sk-or-123',
      ANTHROPIC_API_KEY: 'sk-ant-old',
    });
    expect(cfg.apiKey).toBe('sk-or-123');
  });
});

describe('validateProviderConfig', () => {
  it('requires API key for anthropic/openai/google/openrouter in api mode', () => {
    expect(validateProviderConfig({ engine: 'anthropic', mode: 'api' })).toContain('API key');
    expect(validateProviderConfig({ engine: 'openai', mode: 'api' })).toContain('API key');
    expect(validateProviderConfig({ engine: 'google', mode: 'api' })).toContain('API key');
    expect(validateProviderConfig({ engine: 'openrouter', mode: 'api' })).toContain('API key');
  });

  it('allows ollama in api mode without an API key', () => {
    expect(validateProviderConfig({ engine: 'ollama', mode: 'api' })).toBeNull();
  });

  it('allows anthropic in cli mode without an API key', () => {
    expect(validateProviderConfig({ engine: 'anthropic', mode: 'cli' })).toBeNull();
  });

  it('requires cliPath for codex and agy in cli mode', () => {
    expect(validateProviderConfig({ engine: 'openai', mode: 'cli' })).toContain('CLI');
    expect(validateProviderConfig({ engine: 'google', mode: 'cli' })).toContain('CLI');
    expect(
      validateProviderConfig({ engine: 'openai', mode: 'cli', cliPath: '/usr/local/bin/codex' }),
    ).toBeNull();
    expect(validateProviderConfig({ engine: 'openrouter', mode: 'cli' })).toContain(
      'not supported',
    );
    expect(validateProviderConfig({ engine: 'ollama', mode: 'cli' })).toContain('not supported');
  });
});
