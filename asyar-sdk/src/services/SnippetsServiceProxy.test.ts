import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SnippetsServiceProxy } from './SnippetsServiceProxy';
import { messageBroker } from '../ipc/MessageBroker';
import type { ShortcodeMap } from '../contracts/snippets';

vi.mock('../ipc/MessageBroker', () => ({
  messageBroker: { invoke: vi.fn().mockResolvedValue(undefined), on: vi.fn(), off: vi.fn() },
}));

function makeProxy() {
  const invoke = vi.fn().mockResolvedValue(undefined);
  Object.assign(messageBroker, { invoke, on: vi.fn(), off: vi.fn() });
  const proxy = new SnippetsServiceProxy();
  proxy.setExtensionId('ext.test');
  return { proxy, invoke };
}

describe('SnippetsServiceProxy', () => {
  let proxy: SnippetsServiceProxy;
  let invoke: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    ({ proxy, invoke } = makeProxy());
  });

  it('dispatches registerShortcodes via snippets:registerShortcodes topic', async () => {
    const map: ShortcodeMap = { ':party:': '🎉', ':fire:': '🔥' };
    await proxy.registerShortcodes(map);
    // this.invoke stamps the extensionId structurally as the third arg.
    expect(invoke).toHaveBeenCalledWith(
      'snippets:registerShortcodes',
      { map },
      'ext.test',
      undefined,
    );
  });

  it('dispatches unregisterShortcodes via snippets:unregisterShortcodes topic', async () => {
    await proxy.unregisterShortcodes();
    expect(invoke).toHaveBeenCalledWith('snippets:unregisterShortcodes', {}, 'ext.test', undefined);
  });

  it('rejects malformed keys without dispatching', async () => {
    const bad: ShortcodeMap = { ':Party:': '🎉' };
    await expect(proxy.registerShortcodes(bad)).rejects.toThrow(/snippets:contract/);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('rejects empty expansion strings without dispatching', async () => {
    const bad: ShortcodeMap = { ':party:': '' };
    await expect(proxy.registerShortcodes(bad)).rejects.toThrow(/snippets:contract/);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('accepts an empty map (replaces previous contribution with nothing)', async () => {
    await proxy.registerShortcodes({});
    expect(invoke).toHaveBeenCalledWith(
      'snippets:registerShortcodes',
      { map: {} },
      'ext.test',
      undefined,
    );
  });

  it('dispatches openCreateForm via snippets:openCreateForm topic', async () => {
    await proxy.openCreateForm({ expansion: 'hello' });
    expect(invoke).toHaveBeenCalledWith(
      'snippets:openCreateForm',
      { opts: { expansion: 'hello' } },
      'ext.test',
      undefined,
    );
  });

  it('dispatches getAll, getStatus, and consumeCreatePrefill', async () => {
    await proxy.getAll();
    expect(invoke).toHaveBeenCalledWith('snippets:getAll', undefined, 'ext.test', undefined);

    await proxy.getStatus();
    expect(invoke).toHaveBeenCalledWith('snippets:getStatus', undefined, 'ext.test', undefined);

    await proxy.consumeCreatePrefill();
    expect(invoke).toHaveBeenCalledWith(
      'snippets:consumeCreatePrefill',
      undefined,
      'ext.test',
      undefined,
    );
  });

  it('dispatches create, update, remove, togglePin, togglePrivate, clearAll, paste, setExpansionEnabled, openAccessibilityPreferences', async () => {
    await proxy.create({ name: 'Email', keyword: ';em', expansion: 'a@b.c' });
    expect(invoke).toHaveBeenCalledWith(
      'snippets:create',
      { input: { name: 'Email', keyword: ';em', expansion: 'a@b.c' } },
      'ext.test',
      undefined,
    );

    await proxy.update('s1', { name: 'Updated' });
    expect(invoke).toHaveBeenCalledWith(
      'snippets:update',
      { id: 's1', changes: { name: 'Updated' } },
      'ext.test',
      undefined,
    );

    await proxy.remove('s1');
    expect(invoke).toHaveBeenCalledWith('snippets:remove', { id: 's1' }, 'ext.test', undefined);

    await proxy.togglePin('s1');
    expect(invoke).toHaveBeenCalledWith('snippets:togglePin', { id: 's1' }, 'ext.test', undefined);

    await proxy.togglePrivate('s1');
    expect(invoke).toHaveBeenCalledWith(
      'snippets:togglePrivate',
      { id: 's1' },
      'ext.test',
      undefined,
    );

    await proxy.clearAll();
    expect(invoke).toHaveBeenCalledWith('snippets:clearAll', undefined, 'ext.test', undefined);

    await proxy.paste('hello');
    expect(invoke).toHaveBeenCalledWith(
      'snippets:paste',
      { expansion: 'hello' },
      'ext.test',
      undefined,
    );

    await proxy.setExpansionEnabled(false);
    expect(invoke).toHaveBeenCalledWith(
      'snippets:setExpansionEnabled',
      { enabled: false },
      'ext.test',
      undefined,
    );

    await proxy.openAccessibilityPreferences();
    expect(invoke).toHaveBeenCalledWith(
      'snippets:openAccessibilityPreferences',
      undefined,
      'ext.test',
      undefined,
    );
  });

  it('subscribes and unsubscribes onChanged via snippets:subscribeChanged / unsubscribeChanged', async () => {
    invoke.mockResolvedValueOnce('sub-1');
    const cb = vi.fn();
    const dispose = proxy.onChanged(cb);
    await Promise.resolve();
    expect(invoke).toHaveBeenCalledWith(
      'snippets:subscribeChanged',
      undefined,
      'ext.test',
      undefined,
    );
    dispose();
    await Promise.resolve();
    expect(invoke).toHaveBeenCalledWith(
      'snippets:unsubscribeChanged',
      { subscriptionId: 'sub-1' },
      'ext.test',
      undefined,
    );
  });

  it('retries onChanged subscription on a subsequent call after a failed registration', async () => {
    invoke.mockRejectedValueOnce(new Error('not ready')).mockResolvedValueOnce('sub-2');
    const dispose1 = proxy.onChanged(vi.fn());
    await Promise.resolve();
    await Promise.resolve();

    const dispose2 = proxy.onChanged(vi.fn());
    await Promise.resolve();
    expect(invoke).toHaveBeenCalledTimes(2);
    dispose1();
    dispose2();
  });
});
