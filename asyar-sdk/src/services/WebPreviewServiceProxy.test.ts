import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WebPreviewServiceProxy } from './WebPreviewServiceProxy';

const { mockInvoke } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
}));

vi.mock('../ipc/MessageBroker', () => {
  const broker = {
    invoke: mockInvoke,
    on: vi.fn(),
    off: vi.fn(),
  };
  return {
    messageBroker: broker,
    MessageBroker: {
      getInstance: vi.fn(() => broker),
    },
  };
});

describe('WebPreviewServiceProxy', () => {
  let proxy: WebPreviewServiceProxy;

  beforeEach(() => {
    vi.clearAllMocks();
    proxy = new WebPreviewServiceProxy();
  });

  it('forwards createFromUrl with options and timeout headroom', async () => {
    const expected = { status: 'ok', previewUrl: 'asyar-preview://localhost/abc' };
    mockInvoke.mockResolvedValueOnce(expected);

    const res = await proxy.createFromUrl('https://example.com', { timeout: 12000 });

    expect(mockInvoke).toHaveBeenCalledWith(
      'webPreview:createFromUrl',
      { url: 'https://example.com', options: { timeout: 12000 } },
      '',
      27000,
    );
    expect(res).toEqual(expected);
  });

  it('forwards createFromHtml with options', async () => {
    const expected = { status: 'ok', previewUrl: 'asyar-preview://localhost/def' };
    mockInvoke.mockResolvedValueOnce(expected);

    const res = await proxy.createFromHtml('<p>hi</p>', {
      baseUrl: 'https://example.com',
      allowRemoteResources: false,
    });

    expect(mockInvoke).toHaveBeenCalledWith(
      'webPreview:createFromHtml',
      {
        html: '<p>hi</p>',
        options: { baseUrl: 'https://example.com', allowRemoteResources: false },
      },
      '',
      undefined,
    );
    expect(res).toEqual(expected);
  });

  it('forwards revoke with token', async () => {
    mockInvoke.mockResolvedValueOnce(undefined);

    await proxy.revoke('0123456789abcdef0123456789abcdef');

    expect(mockInvoke).toHaveBeenCalledWith(
      'webPreview:revoke',
      { token: '0123456789abcdef0123456789abcdef' },
      '',
      undefined,
    );
  });
});
