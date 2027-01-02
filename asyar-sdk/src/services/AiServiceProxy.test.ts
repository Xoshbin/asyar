/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../ipc/MessageBroker', () => ({
  messageBroker: {
    invoke: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
  },
}));

import { AiServiceProxy } from './AiServiceProxy';
import { messageBroker } from '../ipc/MessageBroker';

describe('AiServiceProxy', () => {
  let proxy: AiServiceProxy;
  let mockInvoke: any;

  beforeEach(() => {
    vi.clearAllMocks();
    mockInvoke = vi.fn().mockResolvedValue('Default response');
    Object.assign(messageBroker, {
      invoke: mockInvoke,
      on: vi.fn(),
      off: vi.fn(),
    });
    proxy = new AiServiceProxy();
    proxy.setExtensionId('test.extension');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('complete', () => {
    it('invokes ai:complete with prompt and options and returns result', async () => {
      mockInvoke.mockResolvedValueOnce('Hello world!');

      const result = await proxy.complete('Translate to English', { temperature: 0.7 });

      expect(mockInvoke).toHaveBeenCalledWith(
        'ai:complete',
        {
          prompt: 'Translate to English',
          options: { temperature: 0.7 },
        },
        'test.extension',
        undefined,
      );
      expect(result).toBe('Hello world!');
    });

    it('returns empty string if invoke returns null/undefined', async () => {
      mockInvoke.mockResolvedValueOnce(undefined);

      const result = await proxy.complete('Summarize this');

      expect(mockInvoke).toHaveBeenCalledWith(
        'ai:complete',
        {
          prompt: 'Summarize this',
          options: undefined,
        },
        'test.extension',
        undefined,
      );
      expect(result).toBe('');
    });

    it('throws immediately if signal is already aborted', async () => {
      const controller = new AbortController();
      controller.abort(new Error('Pre-aborted'));

      await expect(proxy.complete('Prompt', { signal: controller.signal })).rejects.toThrow(
        'Pre-aborted',
      );

      expect(mockInvoke).not.toHaveBeenCalled();
    });

    it('rejects when signal aborts during in-flight invoke', async () => {
      let resolveInvoke!: (val: string) => void;
      mockInvoke.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveInvoke = resolve;
        }),
      );

      const controller = new AbortController();
      const promise = proxy.complete('Prompt', { signal: controller.signal });

      controller.abort(new Error('User aborted'));

      await expect(promise).rejects.toThrow('User aborted');
      resolveInvoke('too late');
    });

    it('forwards model override in options to ai:complete', async () => {
      mockInvoke.mockResolvedValueOnce('Response from claude');

      const result = await proxy.complete('Summarize', {
        temperature: 0.2,
        model: { providerId: 'anthropic', modelId: 'claude-sonnet-4-6' },
      });

      expect(mockInvoke).toHaveBeenCalledWith(
        'ai:complete',
        {
          prompt: 'Summarize',
          options: {
            temperature: 0.2,
            model: { providerId: 'anthropic', modelId: 'claude-sonnet-4-6' },
          },
        },
        'test.extension',
        undefined,
      );
      expect(result).toBe('Response from claude');
    });

    it('forwards model override alongside AbortSignal and aborts cleanly', async () => {
      let resolveInvoke!: (val: string) => void;
      mockInvoke.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveInvoke = resolve;
        }),
      );
      const controller = new AbortController();
      const promise = proxy.complete('Summarize', {
        model: { providerId: 'anthropic', modelId: 'claude-sonnet-4-6' },
        signal: controller.signal,
      });

      expect(mockInvoke).toHaveBeenCalledWith(
        'ai:complete',
        {
          prompt: 'Summarize',
          options: expect.objectContaining({
            model: { providerId: 'anthropic', modelId: 'claude-sonnet-4-6' },
          }),
        },
        'test.extension',
        undefined,
      );

      controller.abort(new Error('Aborted override'));
      await expect(promise).rejects.toThrow('Aborted override');
      resolveInvoke('late');
    });

    it('propagates errors from invoke', async () => {
      mockInvoke.mockRejectedValueOnce(new Error('Provider rate limit'));

      await expect(proxy.complete('Hello')).rejects.toThrow('Provider rate limit');
    });
  });

  describe('stream', () => {
    it('invokes ai:streamChat and delivers chunk events to onChunk', async () => {
      let capturedStreamId = '';
      mockInvoke.mockImplementationOnce(async (_cmd: string, payload: any) => {
        capturedStreamId = payload.streamId;
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              type: 'asyar:stream',
              streamId: capturedStreamId,
              phase: 'chunk',
              data: { delta: 'Hel' },
            },
          }),
        );
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              type: 'asyar:stream',
              streamId: capturedStreamId,
              phase: 'chunk',
              data: { delta: 'lo!' },
            },
          }),
        );
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              type: 'asyar:stream',
              streamId: capturedStreamId,
              phase: 'done',
            },
          }),
        );
        return 'Hello!';
      });

      const chunks: string[] = [];
      const result = await proxy.stream('Say hello', (delta) => chunks.push(delta), {
        temperature: 0.5,
      });

      expect(mockInvoke).toHaveBeenCalledWith(
        'ai:streamChat',
        {
          prompt: 'Say hello',
          streamId: expect.any(String),
          options: { temperature: 0.5 },
        },
        'test.extension',
        undefined,
      );
      expect(chunks).toEqual(['Hel', 'lo!']);
      expect(result).toBe('Hello!');
    });

    it('handles string chunk payloads directly', async () => {
      mockInvoke.mockImplementationOnce(async (_cmd: string, payload: any) => {
        const streamId = payload.streamId;
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              type: 'asyar:stream',
              streamId,
              phase: 'chunk',
              data: 'Chunk1',
            },
          }),
        );
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              type: 'asyar:stream',
              streamId,
              phase: 'done',
            },
          }),
        );
        return 'Chunk1';
      });

      const chunks: string[] = [];
      const result = await proxy.stream('Test', (delta) => chunks.push(delta));

      expect(chunks).toEqual(['Chunk1']);
      expect(result).toBe('Chunk1');
    });

    it('rejects on stream error phase', async () => {
      mockInvoke.mockImplementationOnce(async (_cmd: string, payload: any) => {
        const streamId = payload.streamId;
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              type: 'asyar:stream',
              streamId,
              phase: 'error',
              data: { error: { message: 'Out of credits' } },
            },
          }),
        );
        return new Promise(() => {});
      });

      const chunks: string[] = [];
      await expect(proxy.stream('Test', (d) => chunks.push(d))).rejects.toThrow('Out of credits');
    });

    it('posts asyar:stream:abort to window.parent and rejects on signal abort', async () => {
      const postMessage = vi.spyOn(window.parent, 'postMessage');
      mockInvoke.mockReturnValueOnce(new Promise(() => {}));

      const controller = new AbortController();
      const promise = proxy.stream('Stream', vi.fn(), { signal: controller.signal });

      controller.abort(new Error('User cancelled'));

      await expect(promise).rejects.toThrow('User cancelled');
      expect(postMessage).toHaveBeenCalledWith(
        {
          type: 'asyar:stream:abort',
          streamId: expect.any(String),
        },
        '*',
      );
    });

    it('throws immediately if signal is already aborted before stream starts', async () => {
      const controller = new AbortController();
      controller.abort(new Error('Pre-aborted'));

      await expect(proxy.stream('Stream', vi.fn(), { signal: controller.signal })).rejects.toThrow(
        'Pre-aborted',
      );

      expect(mockInvoke).not.toHaveBeenCalled();
    });

    it('ignores messages for different stream IDs or message types', async () => {
      mockInvoke.mockImplementationOnce(async (_cmd: string, payload: any) => {
        const streamId = payload.streamId;
        // Other stream message
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              type: 'asyar:stream',
              streamId: 'other-stream',
              phase: 'chunk',
              data: 'wrong',
            },
          }),
        );
        // Correct stream message
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              type: 'asyar:stream',
              streamId,
              phase: 'chunk',
              data: 'correct',
            },
          }),
        );
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              type: 'asyar:stream',
              streamId,
              phase: 'done',
            },
          }),
        );
        return 'correct';
      });

      const chunks: string[] = [];
      const result = await proxy.stream('Test', (d) => chunks.push(d));

      expect(chunks).toEqual(['correct']);
      expect(result).toBe('correct');
    });

    it('forwards model override in options to ai:streamChat', async () => {
      mockInvoke.mockImplementationOnce(async (_cmd: string, payload: any) => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              type: 'asyar:stream',
              streamId: payload.streamId,
              phase: 'chunk',
              data: { delta: 'ok' },
            },
          }),
        );
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              type: 'asyar:stream',
              streamId: payload.streamId,
              phase: 'done',
            },
          }),
        );
        return 'ok';
      });

      const result = await proxy.stream('Hi', vi.fn(), {
        model: { providerId: 'ollama', modelId: 'llama3.2:latest' },
      });

      expect(mockInvoke).toHaveBeenCalledWith(
        'ai:streamChat',
        {
          prompt: 'Hi',
          streamId: expect.any(String),
          options: { model: { providerId: 'ollama', modelId: 'llama3.2:latest' } },
        },
        'test.extension',
        undefined,
      );
      expect(result).toBe('ok');
    });

    it('forwards model override and aborts stream on AbortSignal', async () => {
      mockInvoke.mockReturnValueOnce(new Promise(() => {}));
      const controller = new AbortController();
      const promise = proxy.stream('Hi', vi.fn(), {
        model: { providerId: 'ollama', modelId: 'llama3.2:latest' },
        signal: controller.signal,
      });

      expect(mockInvoke).toHaveBeenCalledWith(
        'ai:streamChat',
        {
          prompt: 'Hi',
          streamId: expect.any(String),
          options: expect.objectContaining({
            model: { providerId: 'ollama', modelId: 'llama3.2:latest' },
          }),
        },
        'test.extension',
        undefined,
      );

      controller.abort(new Error('Cancelled stream'));
      await expect(promise).rejects.toThrow('Cancelled stream');
    });
  });

  describe('listModels', () => {
    it('invokes ai:listModels and returns configured models', async () => {
      const models = [
        {
          providerId: 'openai',
          providerName: 'OpenAI',
          modelId: 'gpt-4o',
          label: 'GPT-4o',
          isDefault: true,
        },
      ];
      mockInvoke.mockResolvedValueOnce(models);

      const result = await proxy.listModels();

      expect(mockInvoke).toHaveBeenCalledWith('ai:listModels', {}, 'test.extension', undefined);
      expect(result).toEqual(models);
    });

    it('returns an empty array when host returns non-array', async () => {
      mockInvoke.mockResolvedValueOnce(undefined);

      await expect(proxy.listModels()).resolves.toEqual([]);
    });

    it('propagates errors from ai:listModels', async () => {
      mockInvoke.mockRejectedValueOnce(new Error('Permission denied'));

      await expect(proxy.listModels()).rejects.toThrow('Permission denied');
    });
  });

  describe('registerWebSearchEngine', () => {
    it('registers an engine handler and invokes it', async () => {
      const mockSearch = vi.fn().mockResolvedValue({
        sources: [{ title: 'Example', url: 'https://example.com' }],
        results: [{ title: 'Example', url: 'https://example.com', snippet: 'Text' }],
      });

      const unregister = proxy.registerWebSearchEngine({
        id: 'test-engine',
        search: mockSearch,
      });

      const controller = new AbortController();
      const result = await proxy.invokeWebSearchHandler(
        'test-engine',
        { query: 'test query', limit: 5 },
        controller.signal,
      );

      expect(mockSearch).toHaveBeenCalledWith({ query: 'test query', limit: 5 }, controller.signal);
      expect(result.sources).toHaveLength(1);
      expect(result.results).toHaveLength(1);

      // Unregistering removes the handler
      unregister();
      await expect(
        proxy.invokeWebSearchHandler(
          'test-engine',
          { query: 'test query', limit: 5 },
          controller.signal,
        ),
      ).rejects.toThrow('No search handler registered for engine: "test-engine"');
    });

    it('throws if engine descriptor is invalid', () => {
      expect(() => proxy.registerWebSearchEngine(null as any)).toThrow();
      expect(() => proxy.registerWebSearchEngine({ id: '', search: vi.fn() } as any)).toThrow();
      expect(() =>
        proxy.registerWebSearchEngine({ id: 'bad id!', search: vi.fn() } as any),
      ).toThrow();
      expect(() => proxy.registerWebSearchEngine({ id: 'test', search: null as any })).toThrow();
    });

    it('rejects invokeWebSearchHandler on invalid engine IDs', async () => {
      const controller = new AbortController();
      await expect(
        proxy.invokeWebSearchHandler('invalid id!', { query: 'test', limit: 5 }, controller.signal),
      ).rejects.toThrow('Invalid engine ID');
      await expect(
        proxy.invokeWebSearchHandler('', { query: 'test', limit: 5 }, controller.signal),
      ).rejects.toThrow('Invalid engine ID');
    });
  });

  describe('registerWebReader', () => {
    it('registers a web reader handler and invokes it', async () => {
      const mockRead = vi.fn().mockResolvedValue({
        url: 'https://example.com/article',
        title: 'Example Article',
        content: '# Example Article\n\nContent here',
        status: 200,
      });

      const unregister = proxy.registerWebReader({
        id: 'jina-reader',
        read: mockRead,
      });

      const controller = new AbortController();
      const result = await proxy.invokeWebReaderHandler(
        'jina-reader',
        { url: 'https://example.com/article', apiKey: 'jina_123' },
        controller.signal,
      );

      expect(mockRead).toHaveBeenCalledWith(
        { url: 'https://example.com/article', apiKey: 'jina_123' },
        controller.signal,
      );
      expect(result.title).toBe('Example Article');
      expect(result.content).toBe('# Example Article\n\nContent here');

      // Unregistering removes the handler
      unregister();
      await expect(
        proxy.invokeWebReaderHandler(
          'jina-reader',
          { url: 'https://example.com/article' },
          controller.signal,
        ),
      ).rejects.toThrow('No web reader registered with ID: "jina-reader"');
    });

    it('uses unique registration token so stale unregister does not delete active replacement', async () => {
      const mockRead1 = vi.fn().mockResolvedValue({
        url: 'https://example.com',
        content: 'Version 1',
      });
      const mockRead2 = vi.fn().mockResolvedValue({
        url: 'https://example.com',
        content: 'Version 2',
      });

      const unregister1 = proxy.registerWebReader({
        id: 'jina-reader',
        read: mockRead1,
      });

      // Replacement registration with same ID
      const unregister2 = proxy.registerWebReader({
        id: 'jina-reader',
        read: mockRead2,
      });

      // Stale cleanup from first registration
      unregister1();

      const controller = new AbortController();
      const result = await proxy.invokeWebReaderHandler(
        'jina-reader',
        { url: 'https://example.com' },
        controller.signal,
      );

      // Active replacement must still be intact and answer
      expect(result.content).toBe('Version 2');

      // Active unregister removes it
      unregister2();
      await expect(
        proxy.invokeWebReaderHandler(
          'jina-reader',
          { url: 'https://example.com' },
          controller.signal,
        ),
      ).rejects.toThrow('No web reader registered with ID: "jina-reader"');
    });

    it('throws if reader descriptor is invalid', () => {
      expect(() => proxy.registerWebReader(null as any)).toThrow();
      expect(() => proxy.registerWebReader({ id: '', read: vi.fn() } as any)).toThrow();
      expect(() =>
        proxy.registerWebReader({ id: 'bad id with spaces!', read: vi.fn() } as any),
      ).toThrow();
      expect(() => proxy.registerWebReader({ id: 'jina', read: null as any })).toThrow();
    });

    it('rejects invokeWebReaderHandler on invalid reader IDs', async () => {
      const controller = new AbortController();
      await expect(
        proxy.invokeWebReaderHandler(
          'invalid id!',
          { url: 'https://example.com' },
          controller.signal,
        ),
      ).rejects.toThrow('Invalid reader ID');
      await expect(
        proxy.invokeWebReaderHandler('', { url: 'https://example.com' }, controller.signal),
      ).rejects.toThrow('Invalid reader ID');
    });
  });

  describe('registerAiProvider & invoke handlers', () => {
    it('registers an ai provider, streams chunks, and allows unregistering', async () => {
      const mockStream = vi.fn().mockImplementation(async (req, onChunk) => {
        onChunk({ type: 'token', token: 'Hello' });
        onChunk({ type: 'token', token: ' world' });
      });
      const mockList = vi.fn().mockResolvedValue([{ id: 'm1', label: 'Model 1' }]);

      const unregister = proxy.registerAiProvider({
        id: 'groq',
        completeStream: mockStream,
        listModels: mockList,
      });

      const controller = new AbortController();
      const chunks: any[] = [];
      await proxy.invokeAiProviderStream(
        'groq',
        { messages: [{ role: 'user', content: 'hi' }], modelId: 'm1', maxTokens: 100 },
        (c) => chunks.push(c),
        controller.signal,
      );

      expect(mockStream).toHaveBeenCalled();
      expect(chunks).toEqual([
        { type: 'token', token: 'Hello' },
        { type: 'token', token: ' world' },
      ]);

      const models = await proxy.invokeAiProviderListModels('groq', {}, controller.signal);
      expect(models).toEqual([{ id: 'm1', label: 'Model 1' }]);

      unregister();
      await expect(
        proxy.invokeAiProviderStream(
          'groq',
          { messages: [], modelId: 'm1', maxTokens: 100 },
          vi.fn(),
          controller.signal,
        ),
      ).rejects.toThrow('No AI provider registered with ID: "groq"');
    });

    it('throws if provider descriptor is invalid', () => {
      expect(() => proxy.registerAiProvider(null as any)).toThrow();
      expect(() => proxy.registerAiProvider({ id: '', completeStream: vi.fn() } as any)).toThrow();
      expect(() =>
        proxy.registerAiProvider({ id: 'bad id!', completeStream: vi.fn() } as any),
      ).toThrow();
      expect(() => proxy.registerAiProvider({ id: 'groq', completeStream: null as any })).toThrow();
    });

    it('rejects invoke on invalid provider IDs', async () => {
      const controller = new AbortController();
      await expect(
        proxy.invokeAiProviderStream(
          'invalid id!',
          { messages: [], modelId: 'm1', maxTokens: 100 },
          vi.fn(),
          controller.signal,
        ),
      ).rejects.toThrow('Invalid provider ID');
      await expect(
        proxy.invokeAiProviderListModels('invalid id!', {}, controller.signal),
      ).rejects.toThrow('Invalid provider ID');
    });
  });

  describe('postMessage structured-clone safety', () => {
    it('strips AbortSignal and unwraps Proxy model refs in complete() so structuredClone succeeds', async () => {
      mockInvoke.mockResolvedValueOnce('Done');
      const controller = new AbortController();
      const proxiedModel = new Proxy({ providerId: 'openai', modelId: 'gpt-4o-mini' }, {});

      await proxy.complete('Fix this', {
        systemPrompt: 'Be concise',
        temperature: 0.1,
        model: proxiedModel,
        signal: controller.signal,
      });

      const payload = mockInvoke.mock.calls[0][1] as Record<string, any>;
      expect('signal' in payload.options).toBe(false);
      expect(payload.options.model).toEqual({ providerId: 'openai', modelId: 'gpt-4o-mini' });
      expect(() => structuredClone(payload)).not.toThrow();
    });

    it('strips AbortSignal and unwraps Proxy model refs in stream() so structuredClone succeeds', async () => {
      mockInvoke.mockImplementationOnce(async (_cmd: string, payload: any) => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: { type: 'asyar:stream', streamId: payload.streamId, phase: 'done' },
          }),
        );
        return 'Done';
      });
      const controller = new AbortController();
      const proxiedModel = new Proxy({ providerId: 'anthropic', modelId: 'claude-sonnet-4-6' }, {});

      await proxy.stream('Fix this', vi.fn(), {
        systemPrompt: 'Be concise',
        temperature: 0.1,
        model: proxiedModel,
        signal: controller.signal,
      });

      const payload = mockInvoke.mock.calls[0][1] as Record<string, any>;
      expect('signal' in payload.options).toBe(false);
      expect(payload.options.model).toEqual({
        providerId: 'anthropic',
        modelId: 'claude-sonnet-4-6',
      });
      expect(() => structuredClone(payload)).not.toThrow();
    });
  });
});
