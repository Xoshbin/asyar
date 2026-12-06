import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotesServiceProxy } from './NotesServiceProxy';
import { messageBroker } from '../ipc/MessageBroker';

vi.mock('../ipc/MessageBroker', () => ({
  messageBroker: {
    invoke: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
  },
}));

function makeProxy() {
  const mockInvoke = vi.fn().mockResolvedValue(undefined);
  Object.assign(messageBroker, {
    invoke: mockInvoke,
    on: vi.fn(),
    off: vi.fn(),
  });
  const proxy = new NotesServiceProxy();
  proxy.setExtensionId('ext.test');
  return { proxy, mockInvoke };
}

describe('NotesServiceProxy', () => {
  beforeEach(() => vi.clearAllMocks());

  it('search → "notes:search" with query and limit', async () => {
    const { proxy, mockInvoke } = makeProxy();
    const hits = [{ id: '1', title: 'Grocery List', snippet: 'milk, eggs' }];
    mockInvoke.mockResolvedValue(hits);
    const result = await proxy.search('milk', 5);
    const call = mockInvoke.mock.calls.find((c: unknown[]) => c[0] === 'notes:search');
    expect(call).toBeDefined();
    expect(call![1]).toMatchObject({ query: 'milk', limit: 5 });
    expect(result).toEqual(hits);
  });

  it('list → "notes:list" with limit', async () => {
    const { proxy, mockInvoke } = makeProxy();
    await proxy.list(10);
    const call = mockInvoke.mock.calls.find((c: unknown[]) => c[0] === 'notes:list');
    expect(call).toBeDefined();
    expect(call![1]).toMatchObject({ limit: 10 });
  });

  it('get → "notes:get" with idOrTitle', async () => {
    const { proxy, mockInvoke } = makeProxy();
    const note = {
      id: '1',
      title: 'Grocery List',
      body: 'milk, eggs',
      pinned: false,
      updatedAt: 1000,
    };
    mockInvoke.mockResolvedValue(note);
    const result = await proxy.get('Grocery List');
    const call = mockInvoke.mock.calls.find((c: unknown[]) => c[0] === 'notes:get');
    expect(call).toBeDefined();
    expect(call![1]).toMatchObject({ idOrTitle: 'Grocery List' });
    expect(result).toEqual(note);
  });

  it('create → "notes:create" with title and body', async () => {
    const { proxy, mockInvoke } = makeProxy();
    mockInvoke.mockResolvedValue({ id: '2', title: 'Idea' });
    const result = await proxy.create('Idea', 'build a launcher');
    const call = mockInvoke.mock.calls.find((c: unknown[]) => c[0] === 'notes:create');
    expect(call).toBeDefined();
    expect(call![1]).toMatchObject({ title: 'Idea', body: 'build a launcher' });
    expect(result).toEqual({ id: '2', title: 'Idea' });
  });

  it('append → "notes:append" with idOrTitle and text', async () => {
    const { proxy, mockInvoke } = makeProxy();
    mockInvoke.mockResolvedValue({ id: '1', title: 'Daily Log' });
    const result = await proxy.append('Daily Log', '10am: standup');
    const call = mockInvoke.mock.calls.find((c: unknown[]) => c[0] === 'notes:append');
    expect(call).toBeDefined();
    expect(call![1]).toMatchObject({ idOrTitle: 'Daily Log', text: '10am: standup' });
    expect(result).toEqual({ id: '1', title: 'Daily Log' });
  });

  it('getAll → "notes:getAll"', async () => {
    const { proxy, mockInvoke } = makeProxy();
    await proxy.getAll();
    expect(mockInvoke).toHaveBeenCalledWith('notes:getAll', undefined, 'ext.test', undefined);
  });

  it('searchFull → "notes:searchFull" with query and limit', async () => {
    const { proxy, mockInvoke } = makeProxy();
    await proxy.searchFull('test', 50);
    expect(mockInvoke).toHaveBeenCalledWith(
      'notes:searchFull',
      { query: 'test', limit: 50 },
      'ext.test',
      undefined,
    );
  });

  it('backlinks → "notes:backlinks" with idOrTitle', async () => {
    const { proxy, mockInvoke } = makeProxy();
    await proxy.backlinks('n1');
    expect(mockInvoke).toHaveBeenCalledWith(
      'notes:backlinks',
      { idOrTitle: 'n1' },
      'ext.test',
      undefined,
    );
  });

  it('upsert → "notes:upsert" unwraps plain object', async () => {
    const { proxy, mockInvoke } = makeProxy();
    const note = { id: '1', title: 'T', body: 'B', createdAt: 1, updatedAt: 2, pinned: false };
    await proxy.upsert(note);
    expect(mockInvoke).toHaveBeenCalledWith('notes:upsert', { note }, 'ext.test', undefined);
  });

  it('update → "notes:update" with id, changes, updatedAt', async () => {
    const { proxy, mockInvoke } = makeProxy();
    await proxy.update('1', { title: 'New' }, 123);
    expect(mockInvoke).toHaveBeenCalledWith(
      'notes:update',
      {
        id: '1',
        changes: { title: 'New' },
        updatedAt: 123,
      },
      'ext.test',
      undefined,
    );
  });

  it('remove / togglePin / exportMarkdown / sticky* invoke expected methods', async () => {
    const { proxy, mockInvoke } = makeProxy();
    await proxy.remove('1');
    await proxy.togglePin('1');
    await proxy.exportMarkdown('1');
    await proxy.stickyOpen('1');
    await proxy.stickyClose('1');
    await proxy.stickyNew();
    await proxy.stickyIsStuck('1');
    expect(mockInvoke).toHaveBeenCalledWith('notes:remove', { id: '1' }, 'ext.test', undefined);
    expect(mockInvoke).toHaveBeenCalledWith('notes:togglePin', { id: '1' }, 'ext.test', undefined);
    expect(mockInvoke).toHaveBeenCalledWith(
      'notes:exportMarkdown',
      { id: '1' },
      'ext.test',
      5 * 60 * 1000,
    );
    expect(mockInvoke).toHaveBeenCalledWith(
      'notes:stickyOpen',
      { noteId: '1' },
      'ext.test',
      undefined,
    );
    expect(mockInvoke).toHaveBeenCalledWith(
      'notes:stickyClose',
      { noteId: '1' },
      'ext.test',
      undefined,
    );
    expect(mockInvoke).toHaveBeenCalledWith('notes:stickyNew', undefined, 'ext.test', undefined);
    expect(mockInvoke).toHaveBeenCalledWith(
      'notes:stickyIsStuck',
      { noteId: '1' },
      'ext.test',
      undefined,
    );
  });

  it('onChanged ref-counts subscribeChanged / unsubscribeChanged', async () => {
    const { proxy, mockInvoke } = makeProxy();
    mockInvoke.mockResolvedValue('sub-1');
    const sharedCb = () => {};
    const dispose1 = proxy.onChanged(sharedCb);
    const dispose2 = proxy.onChanged(sharedCb);
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(mockInvoke).toHaveBeenCalledWith(
      'notes:subscribeChanged',
      undefined,
      'ext.test',
      undefined,
    );
    dispose1();
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    dispose2();
    await Promise.resolve();
    await Promise.resolve();
    expect(mockInvoke).toHaveBeenCalledWith(
      'notes:unsubscribeChanged',
      { subscriptionId: 'sub-1' },
      'ext.test',
      undefined,
    );
  });

  it('onChanged handles subscribeChanged rejection and allows retry', async () => {
    const { proxy, mockInvoke } = makeProxy();
    mockInvoke.mockRejectedValueOnce(new Error('Permission denied'));
    const dispose1 = proxy.onChanged(() => {});
    await Promise.resolve();
    await Promise.resolve();
    dispose1();

    mockInvoke.mockResolvedValueOnce('sub-2');
    const dispose2 = proxy.onChanged(() => {});
    expect(mockInvoke).toHaveBeenCalledTimes(2);
    dispose2();
    await Promise.resolve();
    await Promise.resolve();
    expect(mockInvoke).toHaveBeenCalledWith(
      'notes:unsubscribeChanged',
      { subscriptionId: 'sub-2' },
      'ext.test',
      undefined,
    );
  });
});
