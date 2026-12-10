import { postToExtension } from './extensionDelivery';
import { scriptsManager } from '../scripts/scriptsManager.svelte';
import { runScriptById } from '../scripts/runSelected';
import type { ScriptScanReport } from 'asyar-sdk/contracts';

type ScriptsListenerRole = 'worker' | 'view';

interface ScriptsChangedSub {
  extensionId: string;
  role: ScriptsListenerRole;
}

const changedSubscribers = new Map<string, ScriptsChangedSub>();
let unlistenManagerChanged: (() => void) | null = null;

function ensureManagerChangedListener(): void {
  if (unlistenManagerChanged) return;
  unlistenManagerChanged = scriptsManager.subscribe(() => {
    const delivered = new Set<string>();
    for (const sub of changedSubscribers.values()) {
      const targetKey = `${sub.extensionId}\0${sub.role}`;
      if (delivered.has(targetKey)) continue;
      delivered.add(targetKey);
      postToExtension(sub.extensionId, sub.role, {
        type: 'asyar:event:scripts:changed',
        payload: {},
      });
    }
  });
}

function cloneReport(report: ScriptScanReport): ScriptScanReport {
  // Unwrap Svelte 5 $state proxies so postMessage structuredClone succeeds.
  return JSON.parse(JSON.stringify(report)) as ScriptScanReport;
}

export const scriptsService = {
  async getAll(): Promise<ScriptScanReport> {
    return cloneReport(scriptsManager.getReport());
  },

  async listDirectories(): Promise<string[]> {
    return [...(await scriptsManager.listDirectories())];
  },

  async subscribeChanged(
    subscriberId: string,
    role: ScriptsListenerRole = 'view',
  ): Promise<string> {
    const subscriptionId = crypto.randomUUID();
    changedSubscribers.set(subscriptionId, { extensionId: subscriberId, role });
    ensureManagerChangedListener();
    return subscriptionId;
  },

  async unsubscribeChanged(subscriptionId: string): Promise<void> {
    changedSubscribers.delete(subscriptionId);
    if (changedSubscribers.size === 0 && unlistenManagerChanged) {
      unlistenManagerChanged();
      unlistenManagerChanged = null;
    }
  },

  async pickDirectory(): Promise<string | null> {
    return scriptsManager.pickDirectory();
  },

  async addDirectory(path: string): Promise<void> {
    await scriptsManager.addDirectory(path);
  },

  async removeDirectory(path: string): Promise<void> {
    await scriptsManager.removeDirectory(path);
  },

  async rescan(): Promise<ScriptScanReport> {
    const report = await scriptsManager.rescan();
    return cloneReport(report);
  },

  async makeExecutable(path: string): Promise<void> {
    await scriptsManager.makeExecutable(path);
  },

  async run(dynamicId: string, args?: Record<string, unknown>): Promise<void> {
    if (!scriptsManager.getScriptByDynamicId(dynamicId)) {
      throw new Error(`Script "${dynamicId}" not found`);
    }
    await runScriptById(dynamicId, args);
  },
};
