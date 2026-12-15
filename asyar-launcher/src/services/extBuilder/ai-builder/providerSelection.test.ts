import { describe, expect, it } from 'vitest';
import {
  listReadyBuilderProviders,
  pickDefaultBuilderProviderId,
  providerNeedsClaudeRuntime,
} from './providerSelection';
import type { AiCredentialStatus } from '../../../bindings';

const emptyCreds: AiCredentialStatus = {
  providers: {},
  webSearch: {},
  webReader: {},
};

describe('listReadyBuilderProviders', () => {
  it('includes CLI-mode providers without requiring an API key', () => {
    const providers = {
      anthropic: { enabled: true, connectionMode: 'cli' as const, name: 'Claude Code' },
      openai_cli: {
        enabled: true,
        providerType: 'openai' as const,
        connectionMode: 'cli' as const,
        name: 'Codex CLI',
      },
      google_cli: {
        enabled: true,
        providerType: 'google' as const,
        connectionMode: 'cli' as const,
        name: 'AGY CLI',
      },
    };
    const ready = listReadyBuilderProviders(providers, emptyCreds);
    expect(ready.map((p) => p.id)).toEqual(['anthropic', 'openai_cli', 'google_cli']);
    expect(ready[0].label).toContain('CLI');
  });

  it('includes API-key providers only when credentials are configured, plus ollama', () => {
    const providers = {
      openai: { enabled: true, providerType: 'openai' as const, lastModelId: 'gpt-4.1' },
      google: { enabled: true, providerType: 'google' as const },
      ollama: { enabled: true, providerType: 'ollama' as const, lastModelId: 'qwen2.5-coder' },
      disabled_p: { enabled: false, providerType: 'anthropic' as const },
    };
    const creds: AiCredentialStatus = {
      providers: { openai: 'configured', google: 'notConfigured', disabled_p: 'configured' },
      webSearch: {},
      webReader: {},
    };
    const ready = listReadyBuilderProviders(providers, creds);
    expect(ready.map((p) => p.id)).toEqual(['openai', 'ollama']);
    expect(ready[0].label).toContain('gpt-4.1');
  });
});

describe('pickDefaultBuilderProviderId', () => {
  it('prefers defaultAgentId when ready, otherwise falls back to first ready', () => {
    const ready = [
      { id: 'openai', label: 'OpenAI', config: { enabled: true }, needsClaudeRuntime: false },
      { id: 'anthropic', label: 'Anthropic', config: { enabled: true }, needsClaudeRuntime: true },
    ];
    expect(pickDefaultBuilderProviderId(ready, 'anthropic')).toBe('anthropic');
    expect(pickDefaultBuilderProviderId(ready, 'missing')).toBe('openai');
    expect(pickDefaultBuilderProviderId([], 'anthropic')).toBeNull();
  });
});

describe('providerNeedsClaudeRuntime', () => {
  it('returns true only for anthropic/claude providers', () => {
    expect(providerNeedsClaudeRuntime('anthropic', { enabled: true })).toBe(true);
    expect(
      providerNeedsClaudeRuntime('my_claude', { enabled: true, providerType: 'anthropic' }),
    ).toBe(true);
    expect(providerNeedsClaudeRuntime('openai', { enabled: true, providerType: 'openai' })).toBe(
      false,
    );
    expect(providerNeedsClaudeRuntime('google', { enabled: true, providerType: 'google' })).toBe(
      false,
    );
  });
});
