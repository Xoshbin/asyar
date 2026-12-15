import { BaseServiceProxy } from './BaseServiceProxy';
import type { IScriptsService, ScriptScanReport } from '../contracts/scripts';

/** SDK-side proxy for the host scripts service. */
export class ScriptsServiceProxy extends BaseServiceProxy implements IScriptsService {
  private static readonly DIALOG_TIMEOUT_MS = 5 * 60 * 1000;
  private changedCallbacks = new Set<() => void>();
  private changedListenerAttached = false;
  private changedSubPromise: Promise<string> | null = null;

  private ensureChangedListener(): void {
    if (this.changedListenerAttached) return;
    this.changedListenerAttached = true;
    this.broker.on('asyar:event:scripts:changed', () => {
      for (const cb of [...this.changedCallbacks]) {
        try {
          cb();
        } catch (err) {
          console.error('[ScriptsServiceProxy] onChanged callback error:', err);
        }
      }
    });
  }

  async getAll(): Promise<ScriptScanReport> {
    return this.invoke<ScriptScanReport>('scripts:getAll');
  }

  async listDirectories(): Promise<string[]> {
    return this.invoke<string[]>('scripts:listDirectories');
  }

  onChanged(callback: () => void): () => void {
    this.ensureChangedListener();
    if (!this.changedSubPromise) {
      const subPromise = this.invoke<string>('scripts:subscribeChanged').catch(() => {
        if (this.changedSubPromise === subPromise) {
          this.changedSubPromise = null;
        }
        return '';
      });
      this.changedSubPromise = subPromise;
    }
    const wrapped = () => callback();
    this.changedCallbacks.add(wrapped);

    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      this.changedCallbacks.delete(wrapped);
      if (this.changedCallbacks.size === 0) {
        const p = this.changedSubPromise;
        this.changedSubPromise = null;
        p?.then((subscriptionId) => {
          if (!subscriptionId) return;
          return this.invoke<void>('scripts:unsubscribeChanged', { subscriptionId });
        }).catch(() => {});
      }
    };
  }

  async pickDirectory(): Promise<string | null> {
    return this.invoke<string | null>(
      'scripts:pickDirectory',
      undefined,
      ScriptsServiceProxy.DIALOG_TIMEOUT_MS,
    );
  }

  async addDirectory(path: string): Promise<void> {
    await this.invoke('scripts:addDirectory', { path });
  }

  async removeDirectory(path: string): Promise<void> {
    await this.invoke('scripts:removeDirectory', { path });
  }

  async rescan(): Promise<ScriptScanReport> {
    return this.invoke<ScriptScanReport>('scripts:rescan');
  }

  async makeExecutable(path: string): Promise<void> {
    await this.invoke('scripts:makeExecutable', { path });
  }

  async run(dynamicId: string, args?: Record<string, unknown>): Promise<void> {
    await this.invoke('scripts:run', { dynamicId, args }, ScriptsServiceProxy.DIALOG_TIMEOUT_MS);
  }
}
