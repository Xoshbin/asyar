import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ScriptsServiceProxy } from './ScriptsServiceProxy';
import { messageBroker } from '../ipc/MessageBroker';

vi.mock('../ipc/MessageBroker', () => ({
  messageBroker: { invoke: vi.fn().mockResolvedValue(undefined), on: vi.fn(), off: vi.fn() },
}));

function makeProxy() {
  const invoke = vi.fn().mockResolvedValue(undefined);
  const on = vi.fn();
  Object.assign(messageBroker, { invoke, on, off: vi.fn() });
  const proxy = new ScriptsServiceProxy();
  proxy.setExtensionId('ext.test');
  return { proxy, invoke, on };
}

describe('ScriptsServiceProxy', () => {
  let proxy: ScriptsServiceProxy;
  let invoke: ReturnType<typeof vi.fn>;
  let on: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    ({ proxy, invoke, on } = makeProxy());
  });

  it('routes getAll, listDirectories, and rescan through broker.invoke', async () => {
    invoke.mockResolvedValueOnce({ scripts: [], issues: [] });
    await proxy.getAll();
    expect(invoke).toHaveBeenCalledWith('scripts:getAll', undefined, 'ext.test', undefined);

    invoke.mockResolvedValueOnce(['/tmp/scripts']);
    await proxy.listDirectories();
    expect(invoke).toHaveBeenCalledWith(
      'scripts:listDirectories',
      undefined,
      'ext.test',
      undefined,
    );

    invoke.mockResolvedValueOnce({ scripts: [], issues: [] });
    await proxy.rescan();
    expect(invoke).toHaveBeenCalledWith('scripts:rescan', undefined, 'ext.test', undefined);
  });

  it('routes directory, executable, and run calls with expected payloads', async () => {
    await proxy.pickDirectory();
    expect(invoke).toHaveBeenCalledWith(
      'scripts:pickDirectory',
      undefined,
      'ext.test',
      5 * 60 * 1000,
    );

    await proxy.addDirectory('/Users/me/scripts');
    expect(invoke).toHaveBeenCalledWith(
      'scripts:addDirectory',
      { path: '/Users/me/scripts' },
      'ext.test',
      undefined,
    );

    await proxy.removeDirectory('/Users/me/scripts');
    expect(invoke).toHaveBeenCalledWith(
      'scripts:removeDirectory',
      { path: '/Users/me/scripts' },
      'ext.test',
      undefined,
    );

    await proxy.makeExecutable('/Users/me/scripts/run.sh');
    expect(invoke).toHaveBeenCalledWith(
      'scripts:makeExecutable',
      { path: '/Users/me/scripts/run.sh' },
      'ext.test',
      undefined,
    );

    await proxy.run('dyn-1', { env: 'prod' });
    expect(invoke).toHaveBeenCalledWith(
      'scripts:run',
      { dynamicId: 'dyn-1', args: { env: 'prod' } },
      'ext.test',
      5 * 60 * 1000,
    );
  });

  it('subscribes and unsubscribes onChanged cleanly', async () => {
    invoke.mockResolvedValueOnce('sub-1');
    const cb = vi.fn();
    const dispose = proxy.onChanged(cb);

    expect(on).toHaveBeenCalledWith('asyar:event:scripts:changed', expect.any(Function));
    expect(invoke).toHaveBeenCalledWith(
      'scripts:subscribeChanged',
      undefined,
      'ext.test',
      undefined,
    );

    const handler = on.mock.calls[0][1] as () => void;
    handler();
    expect(cb).toHaveBeenCalledTimes(1);

    dispose();
    await Promise.resolve();
    await Promise.resolve();
    expect(invoke).toHaveBeenCalledWith(
      'scripts:unsubscribeChanged',
      { subscriptionId: 'sub-1' },
      'ext.test',
      undefined,
    );
  });
});
