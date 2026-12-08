import { invokeSafe } from './invokeSafe';
import type { WebPreviewResult } from 'asyar-sdk/contracts';

export async function webPreviewCreateFromUrl(
  callerExtensionId: string | null,
  url: string,
  timeoutMs?: number,
): Promise<WebPreviewResult> {
  return invokeSafe<WebPreviewResult>('web_preview_create_from_url', {
    callerExtensionId,
    url,
    timeoutMs,
  });
}

export async function webPreviewCreateFromHtml(
  callerExtensionId: string | null,
  html: string,
  baseUrl?: string,
  allowRemoteResources?: boolean,
): Promise<WebPreviewResult> {
  return invokeSafe<WebPreviewResult>('web_preview_create_from_html', {
    callerExtensionId,
    html,
    baseUrl,
    allowRemoteResources,
  });
}

export async function webPreviewRevoke(
  callerExtensionId: string | null,
  token: string,
): Promise<void> {
  return invokeSafe<void>('web_preview_revoke', {
    callerExtensionId,
    token,
  });
}
