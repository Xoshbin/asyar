import { BaseServiceProxy } from './BaseServiceProxy';
import type {
  AiBuildStartResult,
  AiBuildStateSnapshot,
  CreatedExtensionInfo,
  IExtBuilderService,
  ReadyBuilderProvidersResponse,
  ScaffoldRequest,
  SecretScanResult,
} from '../contracts/extBuilder';

/** SDK-side proxy for the host extension builder service. */
export class ExtBuilderServiceProxy extends BaseServiceProxy implements IExtBuilderService {
  private static readonly DIALOG_TIMEOUT_MS = 5 * 60 * 1000;
  private static readonly SCAFFOLD_TIMEOUT_MS = 5 * 60 * 1000;
  private static readonly BUILD_START_TIMEOUT_MS = 10 * 60 * 1000;

  private buildStateCallbacks = new Set<(state: AiBuildStateSnapshot) => void>();
  private buildStateListenerAttached = false;
  private buildStateSubPromise: Promise<string> | null = null;

  private scaffoldProgressCallbacks = new Set<(status: string) => void>();
  private scaffoldProgressListenerAttached = false;
  private scaffoldProgressSubPromise: Promise<string> | null = null;

  private ensureBuildStateListener(): void {
    if (this.buildStateListenerAttached) return;
    this.buildStateListenerAttached = true;
    this.broker.on('asyar:event:extBuilder:buildState', (payload) => {
      const snapshot = payload as AiBuildStateSnapshot;
      for (const cb of [...this.buildStateCallbacks]) {
        try {
          cb(snapshot);
        } catch (err) {
          console.error('[ExtBuilderServiceProxy] subscribeBuildState callback error:', err);
        }
      }
    });
  }

  private ensureScaffoldProgressListener(): void {
    if (this.scaffoldProgressListenerAttached) return;
    this.scaffoldProgressListenerAttached = true;
    this.broker.on('asyar:event:extBuilder:scaffoldProgress', (payload) => {
      const status =
        typeof payload === 'string'
          ? payload
          : ((payload as { status?: string } | null)?.status ?? '');
      for (const cb of [...this.scaffoldProgressCallbacks]) {
        try {
          cb(status);
        } catch (err) {
          console.error('[ExtBuilderServiceProxy] onScaffoldProgress callback error:', err);
        }
      }
    });
  }

  async pickDirectory(): Promise<string | null> {
    return this.invoke<string | null>(
      'extBuilder:pickDirectory',
      undefined,
      ExtBuilderServiceProxy.DIALOG_TIMEOUT_MS,
    );
  }

  async scaffold(request: ScaffoldRequest): Promise<void> {
    await this.invoke(
      'extBuilder:scaffold',
      { request },
      ExtBuilderServiceProxy.SCAFFOLD_TIMEOUT_MS,
    );
  }

  onScaffoldProgress(callback: (status: string) => void): () => void {
    this.ensureScaffoldProgressListener();
    if (!this.scaffoldProgressSubPromise) {
      const subPromise = this.invoke<string>('extBuilder:subscribeScaffoldProgress').catch(() => {
        if (this.scaffoldProgressSubPromise === subPromise) {
          this.scaffoldProgressSubPromise = null;
        }
        return '';
      });
      this.scaffoldProgressSubPromise = subPromise;
    }
    const wrapped = (status: string) => callback(status);
    this.scaffoldProgressCallbacks.add(wrapped);

    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      this.scaffoldProgressCallbacks.delete(wrapped);
      if (this.scaffoldProgressCallbacks.size === 0) {
        const p = this.scaffoldProgressSubPromise;
        this.scaffoldProgressSubPromise = null;
        p?.then((subscriptionId) => {
          if (!subscriptionId) return;
          return this.invoke<void>('extBuilder:unsubscribeScaffoldProgress', { subscriptionId });
        }).catch(() => {});
      }
    };
  }

  async getBuildState(): Promise<AiBuildStateSnapshot> {
    return this.invoke<AiBuildStateSnapshot>('extBuilder:getBuildState');
  }

  subscribeBuildState(callback: (state: AiBuildStateSnapshot) => void): () => void {
    this.ensureBuildStateListener();
    if (!this.buildStateSubPromise) {
      const subPromise = this.invoke<string>('extBuilder:subscribeBuildState').catch(() => {
        if (this.buildStateSubPromise === subPromise) {
          this.buildStateSubPromise = null;
        }
        return '';
      });
      this.buildStateSubPromise = subPromise;
    }
    const wrapped = (state: AiBuildStateSnapshot) => callback(state);
    this.buildStateCallbacks.add(wrapped);

    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      this.buildStateCallbacks.delete(wrapped);
      if (this.buildStateCallbacks.size === 0) {
        const p = this.buildStateSubPromise;
        this.buildStateSubPromise = null;
        p?.then((subscriptionId) => {
          if (!subscriptionId) return;
          return this.invoke<void>('extBuilder:unsubscribeBuildState', { subscriptionId });
        }).catch(() => {});
      }
    };
  }

  async listReadyProviders(): Promise<ReadyBuilderProvidersResponse> {
    return this.invoke<ReadyBuilderProvidersResponse>('extBuilder:listReadyProviders');
  }

  async startAiBuild(prompt: string, providerId?: string): Promise<AiBuildStartResult> {
    return this.invoke<AiBuildStartResult>(
      'extBuilder:startAiBuild',
      { prompt, providerId },
      ExtBuilderServiceProxy.BUILD_START_TIMEOUT_MS,
    );
  }

  async answerQuestion(value: string): Promise<void> {
    await this.invoke('extBuilder:answerQuestion', { value });
  }

  async cancelBuild(): Promise<void> {
    await this.invoke('extBuilder:cancelBuild');
  }

  async resetBuild(): Promise<void> {
    await this.invoke('extBuilder:resetBuild');
  }

  async approveRuntimes(runtimes: string[]): Promise<boolean> {
    return this.invoke<boolean>(
      'extBuilder:approveRuntimes',
      { runtimes },
      ExtBuilderServiceProxy.DIALOG_TIMEOUT_MS,
    );
  }

  async listCreatedExtensions(): Promise<CreatedExtensionInfo[]> {
    return this.invoke<CreatedExtensionInfo[]>('extBuilder:listCreatedExtensions');
  }

  async searchCreatedExtensions(query: string): Promise<CreatedExtensionInfo[]> {
    return this.invoke<CreatedExtensionInfo[]>('extBuilder:searchCreatedExtensions', { query });
  }

  async openInEditor(path: string): Promise<void> {
    await this.invoke('extBuilder:openInEditor', { path });
  }

  async openTerminal(path: string, command?: string): Promise<void> {
    await this.invoke('extBuilder:openTerminal', { path, command });
  }

  async publishExtension(path: string): Promise<void> {
    await this.invoke(
      'extBuilder:publishExtension',
      { path },
      ExtBuilderServiceProxy.DIALOG_TIMEOUT_MS,
    );
  }

  async scanSecrets(path: string): Promise<SecretScanResult> {
    return this.invoke<SecretScanResult>('extBuilder:scanSecrets', { path });
  }
}
