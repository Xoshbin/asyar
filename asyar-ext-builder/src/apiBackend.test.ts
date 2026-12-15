import { describe, expect, it } from 'bun:test';
import { apiCompleteText, resolveApiBaseUrl, resolveDefaultModel, runApiAgent } from './apiBackend';
import type { BuilderProviderConfig } from './providerConfig';

describe('resolveApiBaseUrl & resolveDefaultModel', () => {
  it('resolves default base urls and trims trailing slashes', () => {
    expect(resolveApiBaseUrl({ engine: 'openai', mode: 'api' })).toBe('https://api.openai.com/v1');
    expect(resolveApiBaseUrl({ engine: 'openrouter', mode: 'api' })).toBe(
      'https://openrouter.ai/api/v1',
    );
    expect(resolveApiBaseUrl({ engine: 'ollama', mode: 'api' })).toBe('http://localhost:11434/v1');
    expect(
      resolveApiBaseUrl({ engine: 'custom', mode: 'api', baseUrl: 'https://my.proxy/v1/' }),
    ).toBe('https://my.proxy/v1');
    expect(() => resolveApiBaseUrl({ engine: 'custom', mode: 'api' })).toThrow();
    expect(() => resolveDefaultModel({ engine: 'custom', mode: 'api' })).toThrow();
  });

  it('picks sensible default models when model is omitted', () => {
    expect(resolveDefaultModel({ engine: 'openai', mode: 'api' })).toBe('gpt-4.1');
    expect(resolveDefaultModel({ engine: 'google', mode: 'api' })).toBe('gemini-2.5-pro');
    expect(resolveDefaultModel({ engine: 'openai', mode: 'api', model: 'gpt-5' })).toBe('gpt-5');
  });
});

describe('apiCompleteText', () => {
  it('completes text via OpenAI-compatible chat/completions', async () => {
    const cfg: BuilderProviderConfig = {
      engine: 'openai',
      mode: 'api',
      apiKey: 'sk-test',
      model: 'gpt-4.1',
    };
    let capturedUrl = '';
    const mockFetch = async (url: string | URL | Request) => {
      capturedUrl = String(url);
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: '{"possible":true,"reason":"ok"}' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const text = await apiCompleteText(cfg, 'Check feasibility', mockFetch as typeof fetch);
    expect(capturedUrl).toBe('https://api.openai.com/v1/chat/completions');
    expect(text).toBe('{"possible":true,"reason":"ok"}');
  });

  it('completes text via Google Gemini generateContent', async () => {
    const cfg: BuilderProviderConfig = {
      engine: 'google',
      mode: 'api',
      apiKey: 'AIza-test',
      model: 'gemini-2.5-pro',
    };
    let capturedUrl = '';
    const mockFetch = async (url: string | URL | Request) => {
      capturedUrl = String(url);
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '{"possible":true,"reason":"ok"}' }] } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const text = await apiCompleteText(cfg, 'Check feasibility', mockFetch as typeof fetch);
    expect(capturedUrl).toContain('gemini-2.5-pro:generateContent');
    expect(text).toBe('{"possible":true,"reason":"ok"}');
  });
});

describe('runApiAgent', () => {
  it('executes tool calls and returns final assistant text', async () => {
    const cfg: BuilderProviderConfig = {
      engine: 'openrouter',
      mode: 'api',
      apiKey: 'sk-or-test',
      model: 'anthropic/claude-sonnet-4',
    };

    let turn = 0;
    const mockFetch = async () => {
      turn += 1;
      if (turn === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'tc_1',
                      type: 'function',
                      function: {
                        name: 'ask_user',
                        arguments: JSON.stringify({ prompt: 'Ready?', inputKind: 'confirm' }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: 'Done!\nEXTENSION_ID=com.test.demo',
              },
            },
          ],
        }),
        { status: 200 },
      );
    };

    const asked: string[] = [];
    const result = await runApiAgent(
      cfg,
      {
        instructions: 'Build demo',
        systemPrompt: 'Guide',
        baseDir: '/tmp/nonexistent-demo',
        capabilitySpecDir: '/tmp/nonexistent-spec',
        askUser: async (p) => {
          asked.push(p);
          return 'yes';
        },
        onStep: () => {},
      },
      mockFetch as typeof fetch,
    );

    expect(asked).toEqual(['Ready?']);
    expect(result.finalText).toContain('EXTENSION_ID=com.test.demo');
  });
});
