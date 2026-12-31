/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const VIEW_PROXY_NAMESPACES = [
  'log',
  'clipboard',
  'extensions',
  'commands',
  'actions',
  'network',
  'settings',
  'statusBar',
  'entitlements',
  'storage',
  'notes',
  'feedback',
  'selection',
  'oauth',
  'shell',
  'fs',
  'interop',
  'cache',
  'search',
  'application',
  'window',
  'power',
  'media',
  'calendar',
  'shortcuts',
  'screen',
  'process',
  'systemEvents',
  'timers',
  'state',
  'onboarding',
  'browser',
  'files',
  'opener',
  'environment',
  'calculator',
  'ai',
  'mcp',
  'snippets',
  'webPreview',
  'portals',
  'raycastImport',
  'scripts',
  'usage',
  'extBuilder',
] as const;

function setRole(role: string | undefined) {
  if (role === undefined) {
    delete (window as any).__ASYAR_ROLE__;
  } else {
    (window as any).__ASYAR_ROLE__ = role;
  }
}

describe('asyar-sdk/view — import-time role assertion', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    setRole(undefined);
  });

  it('throws when __ASYAR_ROLE__ is "worker"', async () => {
    setRole('worker');
    await expect(import('./view')).rejects.toThrow(/view/i);
  });

  it('throws when __ASYAR_ROLE__ is undefined', async () => {
    setRole(undefined);
    await expect(import('./view')).rejects.toThrow(/view/i);
  });

  it('throws when __ASYAR_ROLE__ is a random string', async () => {
    setRole('garbage');
    await expect(import('./view')).rejects.toThrow(/view/i);
  });

  it('resolves when __ASYAR_ROLE__ is "view"', async () => {
    setRole('view');
    const mod = await import('./view');
    expect(mod).toBeTruthy();
    expect(mod.ExtensionContext).toBeTypeOf('function');
  });
});

describe('asyar-sdk/view — entry surface', () => {
  beforeEach(() => {
    vi.resetModules();
    setRole('view');
  });

  afterEach(() => {
    setRole(undefined);
  });

  it('ExtensionContext.proxies contains the full view subset', async () => {
    const { ExtensionContext } = await import('./view');
    const ctx = new ExtensionContext();
    const keys = Object.keys(ctx.proxies).sort();
    expect(keys).toEqual([...VIEW_PROXY_NAMESPACES].sort());
  });

  it('exposes DOM-capable helpers (registerIconElement) and never ships a UI widget kit', async () => {
    const mod = await import('./view');
    expect(mod.registerIconElement).toBeTypeOf('function');
    // Architectural invariant (.agents/rules/05-architecture.md): asyar-sdk never
    // ships interactive UI components or a custom-element widget library; only
    // <asyar-icon> (SVG registry helper) is permitted.
    const sdkSrcDir = dirname(fileURLToPath(import.meta.url));
    expect(existsSync(resolve(sdkSrcDir, 'components'))).toBe(false);
    const elementRegistrars = Object.keys(mod).filter((k) => /^register.*Element$/.test(k));
    expect(elementRegistrars).toEqual(['registerIconElement']);
  });

  it('exposes request but not onRequest (view-only RPC direction)', async () => {
    const { ExtensionContext } = await import('./view');
    const ctx = new ExtensionContext();
    expect((ctx as unknown as { request?: unknown }).request).toBeTypeOf('function');
    expect((ctx as unknown as { onRequest?: unknown }).onRequest).toBeUndefined();
  });

  it('getService("fsWatcher") throws — fs-watch is worker-only', async () => {
    const { ExtensionContext } = await import('./view');
    const ctx = new ExtensionContext();
    expect(() => ctx.getService('fsWatcher')).toThrow(/fsWatcher/);
  });

  it('tags asyar:extension:loaded event with role=view', async () => {
    const parentPostMessage = vi.fn();
    Object.defineProperty(window, 'parent', {
      value: { postMessage: parentPostMessage },
      configurable: true,
    });
    const { ExtensionContext } = await import('./view');
    const ctx = new ExtensionContext();
    ctx.setExtensionId('ext.test');
    expect(parentPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'asyar:extension:loaded',
        extensionId: 'ext.test',
        role: 'view',
      }),
      '*',
    );
  });

  it('re-exports environment from asyar-sdk/view', async () => {
    const mod = await import('./view');
    expect(mod.environment).toBeDefined();
    expect(mod.environment.getEnvironment).toBeTypeOf('function');
    expect(mod.environment.getLocale).toBeTypeOf('function');
    expect(mod.environment.getPaths).toBeTypeOf('function');
  });
});

describe('asyar-sdk/view — onSearch and onKey helpers', () => {
  beforeEach(() => {
    vi.resetModules();
    setRole('view');
  });

  afterEach(() => {
    setRole(undefined);
  });

  it('onSearch delivers query on asyar:view:search, unsubscribes, and does not block raw message listeners', async () => {
    const { onSearch } = await import('./view');
    const received: string[] = [];
    const rawReceived: unknown[] = [];

    const rawListener = (e: MessageEvent) => rawReceived.push(e.data);
    window.addEventListener('message', rawListener);

    const unsubscribe = onSearch((q) => received.push(q));

    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'asyar:view:search', payload: { query: 'hello' } },
      }),
    );
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'asyar:view:other', payload: { query: 'ignored' } },
      }),
    );

    expect(received).toEqual(['hello']);
    expect(rawReceived).toHaveLength(2);

    unsubscribe();
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'asyar:view:search', payload: { query: 'after-unsub' } },
      }),
    );

    expect(received).toEqual(['hello']);
    expect(rawReceived).toHaveLength(3);

    window.removeEventListener('message', rawListener);
  });

  it('onKey delivers ViewKeyEvent on asyar:view:keydown, unsubscribes, and does not block raw message listeners', async () => {
    const { onKey } = await import('./view');
    const received: Array<{
      key: string;
      shiftKey: boolean;
      ctrlKey: boolean;
      metaKey: boolean;
      altKey: boolean;
    }> = [];
    const rawReceived: unknown[] = [];

    const rawListener = (e: MessageEvent) => rawReceived.push(e.data);
    window.addEventListener('message', rawListener);

    const unsubscribe = onKey((ev) => received.push(ev));

    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: 'asyar:view:keydown',
          payload: {
            key: 'Enter',
            shiftKey: true,
            ctrlKey: false,
            metaKey: true,
            altKey: false,
          },
        },
      }),
    );
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'asyar:view:search', payload: { query: 'not-a-key' } },
      }),
    );

    expect(received).toEqual([
      {
        key: 'Enter',
        shiftKey: true,
        ctrlKey: false,
        metaKey: true,
        altKey: false,
      },
    ]);
    expect(rawReceived).toHaveLength(2);

    unsubscribe();
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: 'asyar:view:keydown',
          payload: {
            key: 'Escape',
            shiftKey: false,
            ctrlKey: false,
            metaKey: false,
            altKey: false,
          },
        },
      }),
    );

    expect(received).toHaveLength(1);
    expect(rawReceived).toHaveLength(3);

    window.removeEventListener('message', rawListener);
  });
});

describe('asyar-sdk/view — onShown helper', () => {
  beforeEach(() => {
    vi.resetModules();
    setRole('view');
  });

  afterEach(() => {
    setRole(undefined);
  });

  it('calls back on asyar:view:shown only, and stops after unsubscribe', async () => {
    const { onShown } = await import('./view');
    let calls = 0;

    const unsubscribe = onShown(() => {
      calls += 1;
    });

    window.dispatchEvent(new MessageEvent('message', { data: { type: 'asyar:view:shown' } }));
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'asyar:view:search', payload: { query: 'not-shown' } },
      }),
    );
    window.dispatchEvent(new MessageEvent('message', { data: null }));

    expect(calls).toBe(1);

    unsubscribe();
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'asyar:view:shown' } }));

    expect(calls).toBe(1);
  });

  it('ignores asyar:view:shown from a source other than the parent window', async () => {
    const { onShown } = await import('./view');
    let calls = 0;
    const unsubscribe = onShown(() => {
      calls += 1;
    });

    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'asyar:view:shown' },
        source: { postMessage: () => {} } as unknown as MessageEventSource,
      }),
    );

    expect(calls).toBe(0);
    unsubscribe();
  });
});
