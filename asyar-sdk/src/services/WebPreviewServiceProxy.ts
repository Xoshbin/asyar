import type {
  IWebPreviewService,
  WebPreviewHtmlOptions,
  WebPreviewResult,
  WebPreviewUrlOptions,
} from '../types/WebPreviewType';
import { BaseServiceProxy } from './BaseServiceProxy';

export class WebPreviewServiceProxy extends BaseServiceProxy implements IWebPreviewService {
  async createFromUrl(url: string, options?: WebPreviewUrlOptions): Promise<WebPreviewResult> {
    const ipcTimeout = (options?.timeout ?? 15_000) + 15_000;
    return this.invoke<WebPreviewResult>(
      'webPreview:createFromUrl',
      { url, options: options ?? {} },
      ipcTimeout,
    );
  }

  async createFromHtml(html: string, options?: WebPreviewHtmlOptions): Promise<WebPreviewResult> {
    return this.invoke<WebPreviewResult>('webPreview:createFromHtml', {
      html,
      options: options ?? {},
    });
  }

  async revoke(token: string): Promise<void> {
    return this.invoke<void>('webPreview:revoke', { token });
  }
}
