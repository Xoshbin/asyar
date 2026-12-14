import {
  webPreviewCreateFromHtml,
  webPreviewCreateFromUrl,
  webPreviewRevoke,
} from '../../lib/ipc/webPreviewCommands';
import type {
  WebPreviewHtmlOptions,
  WebPreviewResult,
  WebPreviewUrlOptions,
} from 'asyar-sdk/contracts';

/**
 * Host-side webPreview service. `webPreview` is in `ALWAYS_INJECTS_CALLER_ID`,
 * so every method receives the router-verified caller identity first (`null`
 * for privileged host calls).
 */
export class WebPreviewService {
  async createFromUrl(
    callerExtensionId: string | null,
    url: string,
    options?: WebPreviewUrlOptions,
  ): Promise<WebPreviewResult> {
    return webPreviewCreateFromUrl(callerExtensionId, url, options?.timeout);
  }

  async createFromHtml(
    callerExtensionId: string | null,
    html: string,
    options?: WebPreviewHtmlOptions,
  ): Promise<WebPreviewResult> {
    return webPreviewCreateFromHtml(
      callerExtensionId,
      html,
      options?.baseUrl,
      options?.allowRemoteResources,
    );
  }

  async revoke(callerExtensionId: string | null, token: string): Promise<void> {
    return webPreviewRevoke(callerExtensionId, token);
  }
}

export const webPreviewService = new WebPreviewService();
