import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ExtBuilderServiceProxy } from './ExtBuilderServiceProxy';

describe('ExtBuilderServiceProxy', () => {
  let proxy: ExtBuilderServiceProxy;
  let invokeSpy: ReturnType<typeof vi.spyOn>;
  let brokerOnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    proxy = new ExtBuilderServiceProxy();
    invokeSpy = vi.spyOn(proxy as any, 'invoke').mockResolvedValue(undefined);
    brokerOnSpy = vi.spyOn((proxy as any).broker, 'on').mockImplementation(() => {});
  });

  it('invokes extBuilder:pickDirectory with dialog timeout', async () => {
    invokeSpy.mockResolvedValueOnce('/tmp/my-ext');
    const result = await proxy.pickDirectory();
    expect(result).toBe('/tmp/my-ext');
    expect(invokeSpy).toHaveBeenCalledWith(
      'extBuilder:pickDirectory',
      undefined,
      expect.any(Number),
    );
  });

  it('invokes extBuilder:scaffold with request payload', async () => {
    const request = {
      name: 'My Ext',
      id: 'com.example.my-ext',
      description: 'An example extension',
      location: '/tmp/com.example.my-ext',
      extensionType: 'view' as const,
    };
    await proxy.scaffold(request);
    expect(invokeSpy).toHaveBeenCalledWith('extBuilder:scaffold', { request }, expect.any(Number));
  });

  it('invokes AI builder lifecycle methods', async () => {
    await proxy.getBuildState();
    expect(invokeSpy).toHaveBeenCalledWith('extBuilder:getBuildState');

    await proxy.listReadyProviders();
    expect(invokeSpy).toHaveBeenCalledWith('extBuilder:listReadyProviders');

    await proxy.startAiBuild('build a timer', 'anthropic');
    expect(invokeSpy).toHaveBeenCalledWith(
      'extBuilder:startAiBuild',
      { prompt: 'build a timer', providerId: 'anthropic' },
      expect.any(Number),
    );

    await proxy.answerQuestion('yes');
    expect(invokeSpy).toHaveBeenCalledWith('extBuilder:answerQuestion', { value: 'yes' });

    await proxy.cancelBuild();
    expect(invokeSpy).toHaveBeenCalledWith('extBuilder:cancelBuild');

    await proxy.resetBuild();
    expect(invokeSpy).toHaveBeenCalledWith('extBuilder:resetBuild');

    await proxy.approveRuntimes(['bun', 'claude']);
    expect(invokeSpy).toHaveBeenCalledWith(
      'extBuilder:approveRuntimes',
      { runtimes: ['bun', 'claude'] },
      expect.any(Number),
    );
  });

  it('invokes created extensions and utility methods', async () => {
    await proxy.listCreatedExtensions();
    expect(invokeSpy).toHaveBeenCalledWith('extBuilder:listCreatedExtensions');

    await proxy.searchCreatedExtensions('timer');
    expect(invokeSpy).toHaveBeenCalledWith('extBuilder:searchCreatedExtensions', {
      query: 'timer',
    });

    await proxy.openInEditor('/tmp/ext');
    expect(invokeSpy).toHaveBeenCalledWith('extBuilder:openInEditor', { path: '/tmp/ext' });

    await proxy.openTerminal('/tmp/ext', 'pnpm test');
    expect(invokeSpy).toHaveBeenCalledWith('extBuilder:openTerminal', {
      path: '/tmp/ext',
      command: 'pnpm test',
    });

    await proxy.publishExtension('/tmp/ext');
    expect(invokeSpy).toHaveBeenCalledWith(
      'extBuilder:publishExtension',
      { path: '/tmp/ext' },
      expect.any(Number),
    );

    await proxy.scanSecrets('/tmp/ext');
    expect(invokeSpy).toHaveBeenCalledWith('extBuilder:scanSecrets', { path: '/tmp/ext' });
  });

  it('subscribes and unsubscribes build state updates', async () => {
    invokeSpy.mockResolvedValueOnce('sub-1');
    const cb = vi.fn();
    const unsub = proxy.subscribeBuildState(cb);

    expect(brokerOnSpy).toHaveBeenCalledWith(
      'asyar:event:extBuilder:buildState',
      expect.any(Function),
    );
    expect(invokeSpy).toHaveBeenCalledWith('extBuilder:subscribeBuildState');

    const listener = brokerOnSpy.mock.calls[0][1] as (payload: unknown) => void;
    listener({ job: null, startingLabel: 'Starting…' });
    expect(cb).toHaveBeenCalledWith({ job: null, startingLabel: 'Starting…' });

    unsub();
    await vi.waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('extBuilder:unsubscribeBuildState', {
        subscriptionId: 'sub-1',
      });
    });
  });
});
