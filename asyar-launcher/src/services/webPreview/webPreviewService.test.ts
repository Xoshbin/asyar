import { describe, expect, it, vi, beforeEach } from 'vitest';
import { WebPreviewService } from './webPreviewService';

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
}));

vi.mock('../../lib/ipc/invokeSafe', () => ({
  invokeSafe: invokeMock,
}));

describe('WebPreviewService', () => {
  let service: WebPreviewService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new WebPreviewService();
  });

  it('forwards createFromUrl with callerExtensionId and timeout', async () => {
    invokeMock.mockResolvedValueOnce({ status: 'ok', previewUrl: 'asyar-preview://localhost/abc' });

    const res = await service.createFromUrl('org.asyar.clipboard-history', 'https://example.com', {
      timeout: 12000,
    });

    expect(invokeMock).toHaveBeenCalledWith('web_preview_create_from_url', {
      callerExtensionId: 'org.asyar.clipboard-history',
      url: 'https://example.com',
      timeoutMs: 12000,
    });
    expect(res.status).toBe('ok');
  });

  it('forwards createFromHtml with callerExtensionId and options', async () => {
    invokeMock.mockResolvedValueOnce({ status: 'ok', previewUrl: 'asyar-preview://localhost/def' });

    await service.createFromHtml('ext.a', '<p>hi</p>', {
      baseUrl: 'https://example.com',
      allowRemoteResources: true,
    });

    expect(invokeMock).toHaveBeenCalledWith('web_preview_create_from_html', {
      callerExtensionId: 'ext.a',
      html: '<p>hi</p>',
      baseUrl: 'https://example.com',
      allowRemoteResources: true,
    });
  });

  it('forwards revoke with callerExtensionId and token', async () => {
    invokeMock.mockResolvedValueOnce(undefined);

    await service.revoke('ext.a', '0123456789abcdef0123456789abcdef');

    expect(invokeMock).toHaveBeenCalledWith('web_preview_revoke', {
      callerExtensionId: 'ext.a',
      token: '0123456789abcdef0123456789abcdef',
    });
  });
});
