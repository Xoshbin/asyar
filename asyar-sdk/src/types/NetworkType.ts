export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';
  headers?: Record<string, string>;
  body?: string;
  timeout?: number; // ms, default 30000
  /**
   * Names declared in `permissionArgs['network:secrets']` (requires `network` too).
   * The host injects the secret into the declared header; the token is never
   * visible to the extension and the response is redacted. Only declared exact
   * hosts over HTTPS are allowed, redirects are not followed, and requests are
   * GET-only unless other methods are declared. Empty/omitted references use
   * ordinary fetch without secret injection.
   */
  secretRefs?: string[];
}

export interface NetworkResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string; // always string — binary responses are base64 encoded
  ok: boolean;
}

export interface LanDevice {
  host: string;
  port: number;
  label: string;
}

export interface RequestLanDeviceOptions {
  serviceTypes?: string[];
  reason?: string;
  allowManualEntry?: boolean;
}

export interface RequestLanHostTarget {
  host: string;
  port: number;
  label?: string;
}

export interface WebSocketOptions {
  headers?: Record<string, string>;
}

export interface StreamRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers?: Record<string, string>;
  body?: string;
  timeout?: number; // ms, optional connect/request timeout
}

export interface IStreamHandle {
  readonly streamId: string;
  readonly status: number;
  readonly statusText: string;
  readonly headers: Record<string, string>;
  readonly ok: boolean;
  close(): Promise<void>;
  onChunk(callback: (chunk: string) => void): () => void;
  onError(callback: (error: string) => void): () => void;
  onClose(callback: () => void): () => void;
}

export interface IWebSocketHandle {
  readonly socketId: string;
  send(data: string): Promise<void>;
  close(code?: number, reason?: string): Promise<void>;
  onOpen(callback: () => void): () => void;
  onMessage(callback: (data: string) => void): () => void;
  onError(callback: (error: string) => void): () => void;
  onClose(callback: (info: { code?: number; reason?: string }) => void): () => void;
}

export interface INetworkService {
  listLanDevices(): Promise<LanDevice[]>;
  requestLanDevice(options?: RequestLanDeviceOptions): Promise<LanDevice | null>;
  requestLanHost(target: RequestLanHostTarget): Promise<LanDevice | null>;
  listLoopbackHosts(): Promise<LanDevice[]>;
  requestLoopbackHost(target: RequestLanHostTarget): Promise<LanDevice | null>;
  fetch(url: string, options?: RequestOptions): Promise<NetworkResponse>;
  fetchStream(url: string, options?: StreamRequestOptions): Promise<IStreamHandle>;
  connectWebSocket(url: string, options?: WebSocketOptions): Promise<IWebSocketHandle>;
}
