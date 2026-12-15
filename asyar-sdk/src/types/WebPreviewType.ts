export interface WebPreviewUrlOptions {
  timeout?: number;
}

export interface WebPreviewHtmlOptions {
  baseUrl?: string;
  allowRemoteResources?: boolean;
}

export interface WebPreviewResult {
  status: 'ok' | 'unsupported' | 'error';
  /** Host-minted `asyar-preview://localhost/<token>` (or `http://asyar-preview.localhost/<token>` on Windows). */
  previewUrl?: string;
  token?: string;
  finalUrl?: string;
  contentType?: string;
  title?: string;
  description?: string;
  /** True when the HTML body looks like an empty client-side SPA shell. */
  isLikelySpa?: boolean;
  error?: string;
}

export interface IWebPreviewService {
  createFromUrl(url: string, options?: WebPreviewUrlOptions): Promise<WebPreviewResult>;
  createFromHtml(html: string, options?: WebPreviewHtmlOptions): Promise<WebPreviewResult>;
  revoke(token: string): Promise<void>;
}
