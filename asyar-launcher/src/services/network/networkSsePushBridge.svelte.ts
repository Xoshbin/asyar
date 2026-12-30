import type { UnlistenFn } from '@tauri-apps/api/event';
import { appListen } from '../../lib/ipc/bridgeEvents';
import { logService } from '../log/logService';
import { postToExtension } from '../extension/extensionDelivery';

export interface SseEventPayload {
  stream_id: string;
  extension_id: string;
  origin_role: 'view' | 'worker';
  event_type: 'chunk' | 'error' | 'close';
  data?: string;
}

export interface NetworkSsePushBridge {
  init(): Promise<void>;
  dispose(): void;
}

let unlisten: UnlistenFn | null = null;

export const networkSsePushBridge: NetworkSsePushBridge = {
  async init(): Promise<void> {
    if (unlisten) return;
    unlisten = await appListen<SseEventPayload>('asyar:event:network:sse', (msg) => {
      const payload = msg.payload;
      const delivered = postToExtension(payload.extension_id, payload.origin_role, {
        type: 'asyar:event:network:sse:push',
        payload,
      });
      if (!delivered) {
        logService.debug(
          `[NetworkSsePushBridge] no ${payload.origin_role} target for ${payload.extension_id}; SSE event dropped`,
        );
      }
    });
  },

  dispose(): void {
    unlisten?.();
    unlisten = null;
  },
};
