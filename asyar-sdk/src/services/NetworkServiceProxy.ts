import type {
  INetworkService,
  RequestOptions,
  NetworkResponse,
  StreamRequestOptions,
  IStreamHandle,
  WebSocketOptions,
  IWebSocketHandle,
  LanDevice,
  RequestLanDeviceOptions,
  RequestLanHostTarget,
} from '../types/NetworkType';
import { BaseServiceProxy } from './BaseServiceProxy';

export class NetworkServiceProxy extends BaseServiceProxy implements INetworkService {
  private static readonly PICKER_TIMEOUT_MS = 5 * 60 * 1000;
  async listLanDevices(): Promise<LanDevice[]> {
    return this.broker.invoke('network:listLanDevices', {}) as Promise<LanDevice[]>;
  }

  async requestLanDevice(options?: RequestLanDeviceOptions): Promise<LanDevice | null> {
    return this.invoke<LanDevice | null>(
      'network:requestLanDevice',
      { options: options ?? {} },
      NetworkServiceProxy.PICKER_TIMEOUT_MS,
    );
  }

  async requestLanHost(target: RequestLanHostTarget): Promise<LanDevice | null> {
    return this.invoke<LanDevice | null>(
      'network:requestLanHost',
      { target },
      NetworkServiceProxy.PICKER_TIMEOUT_MS,
    );
  }

  async listLoopbackHosts(): Promise<LanDevice[]> {
    return this.broker.invoke('network:listLoopbackHosts', {}) as Promise<LanDevice[]>;
  }

  async requestLoopbackHost(target: RequestLanHostTarget): Promise<LanDevice | null> {
    return this.invoke<LanDevice | null>(
      'network:requestLoopbackHost',
      { target },
      NetworkServiceProxy.PICKER_TIMEOUT_MS,
    );
  }

  async fetch(url: string, options?: RequestOptions): Promise<NetworkResponse> {
    const { secretRefs: _secretRefs, ...plainOptions } = options ?? {};
    const invokePromise = options?.secretRefs?.length
      ? this.broker.invoke('network:fetchWithSecrets', { url, options })
      : this.broker.invoke('network:fetch', { url, options: plainOptions });
    const ipcTimeout = (options?.timeout ?? 25000) + 15000;
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(
        () => reject(new Error(`IPC Request timed out after ${ipcTimeout}ms`)),
        ipcTimeout,
      ),
    );
    return Promise.race([invokePromise, timeoutPromise]) as Promise<NetworkResponse>;
  }

  async fetchStream(url: string, options?: StreamRequestOptions): Promise<IStreamHandle> {
    const streamId = `sse_${Math.random().toString(36).slice(2)}_${Date.now()}`;
    const chunkListeners = new Set<(chunk: string) => void>();
    const errorListeners = new Set<(error: string) => void>();
    const closeListeners = new Set<() => void>();
    const pendingChunks: string[] = [];
    const pendingErrors: string[] = [];
    let closed = false;

    const fireCloseOnce = (): void => {
      if (closed) return;
      closed = true;
      this.broker.off('asyar:event:network:sse:push', listener);
      closeListeners.forEach((cb) => {
        try {
          cb();
        } catch {
          // Keep notifying other listeners and never block native close.
        }
      });
    };

    const listener = (payload: unknown): void => {
      const p = payload as { stream_id?: string; event_type?: string; data?: string };
      if (p?.stream_id !== streamId) return;
      if (p.event_type === 'chunk' && p.data !== undefined) {
        if (chunkListeners.size) chunkListeners.forEach((cb) => cb(p.data!));
        else pendingChunks.push(p.data);
      } else if (p.event_type === 'error' && p.data !== undefined) {
        if (errorListeners.size) errorListeners.forEach((cb) => cb(p.data!));
        else pendingErrors.push(p.data);
      } else if (p.event_type === 'close') {
        fireCloseOnce();
      }
    };

    this.broker.on('asyar:event:network:sse:push', listener);

    const ipcTimeout = (options?.timeout ?? 20000) + 15000;
    let opened: {
      streamId: string;
      status: number;
      statusText: string;
      headers: Record<string, string>;
      ok: boolean;
    };
    try {
      opened = await this.invoke<typeof opened>(
        'network:sseOpen',
        { streamId, url, options: options ?? {} },
        ipcTimeout,
      );
    } catch (err) {
      this.broker.off('asyar:event:network:sse:push', listener);
      void this.invoke('network:sseClose', { streamId }).catch(() => {});
      throw err;
    }

    const broker = this.broker;
    return {
      streamId: opened.streamId,
      status: opened.status,
      statusText: opened.statusText,
      headers: opened.headers,
      ok: opened.ok,
      async close(): Promise<void> {
        try {
          fireCloseOnce();
        } finally {
          await broker.invoke('network:sseClose', { streamId });
        }
      },
      onChunk(callback: (chunk: string) => void): () => void {
        chunkListeners.add(callback);
        if (pendingChunks.length) pendingChunks.splice(0).forEach(callback);
        return () => chunkListeners.delete(callback);
      },
      onError(callback: (error: string) => void): () => void {
        errorListeners.add(callback);
        if (pendingErrors.length) pendingErrors.splice(0).forEach(callback);
        return () => errorListeners.delete(callback);
      },
      onClose(callback: () => void): () => void {
        closeListeners.add(callback);
        if (closed) callback();
        return () => closeListeners.delete(callback);
      },
    };
  }

  async connectWebSocket(url: string, options?: WebSocketOptions): Promise<IWebSocketHandle> {
    const socketId = `ws_${Math.random().toString(36).slice(2)}_${Date.now()}`;

    const openListeners = new Set<() => void>();
    const messageListeners = new Set<(data: string) => void>();
    const errorListeners = new Set<(err: string) => void>();
    const closeListeners = new Set<(info: { code?: number; reason?: string }) => void>();

    let didOpen = false;
    let closeInfo: { code?: number; reason?: string } | null = null;
    let closeFired = false;

    const fireCloseOnce = (info: { code?: number; reason?: string }): void => {
      if (closeFired) return;
      closeFired = true;
      closeInfo = info;
      this.broker.off('asyar:event:network:wsMessage:push', listener);
      closeListeners.forEach((cb) => cb(info));
    };

    const listener = (payload: unknown): void => {
      const p = payload as {
        socket_id?: string;
        event_type?: string;
        data?: string;
        code?: number;
      };
      if (p?.socket_id !== socketId) return;

      switch (p.event_type) {
        case 'open':
          didOpen = true;
          openListeners.forEach((cb) => cb());
          break;
        case 'message':
          if (p.data !== undefined) {
            messageListeners.forEach((cb) => cb(p.data!));
          }
          break;
        case 'error':
          if (p.data !== undefined) {
            errorListeners.forEach((cb) => cb(p.data!));
          }
          break;
        case 'close':
          fireCloseOnce({ code: p.code, reason: p.data });
          break;
      }
    };

    this.broker.on('asyar:event:network:wsMessage:push', listener);

    try {
      await this.broker.invoke('network:wsConnect', {
        socketId,
        url,
        headers: options?.headers,
      });
    } catch (err) {
      this.broker.off('asyar:event:network:wsMessage:push', listener);
      throw err;
    }

    const broker = this.broker;

    const handle: IWebSocketHandle = {
      socketId,
      async send(data: string): Promise<void> {
        await broker.invoke('network:wsSend', { socketId, message: data });
      },
      async close(code?: number, reason?: string): Promise<void> {
        await broker.invoke('network:wsClose', { socketId, code, reason });
      },
      onOpen(callback: () => void): () => void {
        openListeners.add(callback);
        if (didOpen) callback();
        return () => openListeners.delete(callback);
      },
      onMessage(callback: (data: string) => void): () => void {
        messageListeners.add(callback);
        return () => messageListeners.delete(callback);
      },
      onError(callback: (err: string) => void): () => void {
        errorListeners.add(callback);
        return () => errorListeners.delete(callback);
      },
      onClose(callback: (info: { code?: number; reason?: string }) => void): () => void {
        closeListeners.add(callback);
        if (closeInfo) callback(closeInfo);
        return () => closeListeners.delete(callback);
      },
    };

    return handle;
  }
}
