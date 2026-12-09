import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PortalsServiceProxy } from './PortalsServiceProxy';
import { messageBroker } from '../ipc/MessageBroker';

vi.mock('../ipc/MessageBroker', () => ({
  messageBroker: { invoke: vi.fn().mockResolvedValue(undefined), on: vi.fn(), off: vi.fn() },
}));

function makeProxy() {
  const invoke = vi.fn().mockResolvedValue(undefined);
  const on = vi.fn();
  Object.assign(messageBroker, { invoke, on, off: vi.fn() });
  const proxy = new PortalsServiceProxy();
  proxy.setExtensionId('ext.test');
  return { proxy, invoke, on };
}

describe('PortalsServiceProxy', () => {
  let proxy: PortalsServiceProxy;
  let invoke: ReturnType<typeof vi.fn>;
  let on: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    ({ proxy, invoke, on } = makeProxy());
  });

  it('dispatches getAll and getById via portals:* topics', async () => {
    await proxy.getAll();
    expect(invoke).toHaveBeenCalledWith('portals:getAll', undefined, 'ext.test', undefined);

    await proxy.getById('p1');
    expect(invoke).toHaveBeenCalledWith('portals:getById', { id: 'p1' }, 'ext.test', undefined);
  });

  it('dispatches create, update, remove, togglePin, toggleHiddenInRootSearch', async () => {
    await proxy.create({ name: 'Google', url: 'https://google.com?q={query}' });
    expect(invoke).toHaveBeenCalledWith(
      'portals:create',
      { input: { name: 'Google', url: 'https://google.com?q={query}' } },
      'ext.test',
      undefined,
    );

    await proxy.update('p1', { name: 'Updated' });
    expect(invoke).toHaveBeenCalledWith(
      'portals:update',
      { id: 'p1', changes: { name: 'Updated' } },
      'ext.test',
      undefined,
    );

    await proxy.remove('p1');
    expect(invoke).toHaveBeenCalledWith('portals:remove', { id: 'p1' }, 'ext.test', undefined);

    await proxy.togglePin('p1');
    expect(invoke).toHaveBeenCalledWith('portals:togglePin', { id: 'p1' }, 'ext.test', undefined);

    await proxy.toggleHiddenInRootSearch('p1');
    expect(invoke).toHaveBeenCalledWith(
      'portals:toggleHiddenInRootSearch',
      { id: 'p1' },
      'ext.test',
      undefined,
    );
  });

  it('dispatches importPortals, importFromJsonDialog, open, execute, fetchFavicon, pickPath', async () => {
    await proxy.importPortals([{ name: 'Docs', url: 'https://docs.asyar.org' }]);
    expect(invoke).toHaveBeenCalledWith(
      'portals:importPortals',
      { items: [{ name: 'Docs', url: 'https://docs.asyar.org' }] },
      'ext.test',
      undefined,
    );

    await proxy.importFromJsonDialog();
    expect(invoke).toHaveBeenCalledWith(
      'portals:importFromJsonDialog',
      undefined,
      'ext.test',
      undefined,
    );

    await proxy.open('p1', { openWith: '/Applications/Safari.app' });
    expect(invoke).toHaveBeenCalledWith(
      'portals:open',
      { id: 'p1', opts: { openWith: '/Applications/Safari.app' } },
      'ext.test',
      undefined,
    );

    await proxy.execute('p1', { query: 'asyar' });
    expect(invoke).toHaveBeenCalledWith(
      'portals:execute',
      { id: 'p1', args: { query: 'asyar' } },
      'ext.test',
      undefined,
    );

    await proxy.fetchFavicon('https://google.com');
    expect(invoke).toHaveBeenCalledWith(
      'portals:fetchFavicon',
      { url: 'https://google.com' },
      'ext.test',
      undefined,
    );

    await proxy.pickPath('file');
    expect(invoke).toHaveBeenCalledWith(
      'portals:pickPath',
      { kind: 'file' },
      'ext.test',
      undefined,
    );
  });

  it('subscribes and unsubscribes onChanged via portals:subscribeChanged / unsubscribeChanged', async () => {
    invoke.mockResolvedValueOnce('sub-123');
    const cb = vi.fn();
    const dispose = proxy.onChanged(cb);

    expect(on).toHaveBeenCalledWith('asyar:event:portals:changed', expect.any(Function));
    expect(invoke).toHaveBeenCalledWith(
      'portals:subscribeChanged',
      undefined,
      'ext.test',
      undefined,
    );

    const handler = on.mock.calls[0][1] as () => void;
    handler();
    expect(cb).toHaveBeenCalledTimes(1);

    await Promise.resolve();
    dispose();
    await Promise.resolve();
    expect(invoke).toHaveBeenCalledWith(
      'portals:unsubscribeChanged',
      { subscriptionId: 'sub-123' },
      'ext.test',
      undefined,
    );
  });
});
