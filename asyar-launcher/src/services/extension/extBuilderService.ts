import { open } from '@tauri-apps/plugin-dialog';
import type {
  AiBuildStartResult,
  AiBuildStateSnapshot,
  CreatedExtensionInfo,
  IExtensionManager,
  ReadyBuilderProvidersResponse,
  ScaffoldRequest,
  SecretScanResult,
} from 'asyar-sdk/contracts';
import { postToExtension } from './extensionDelivery';
import { aiGetCredentialStatus, setFocusLock } from '../../lib/ipc/commands';
import { extBuilderCheckRuntimes } from '../../lib/ipc/extensionBuilderCommands';
import { scanForSecret } from '../extBuilder/ai-builder/secretGuard';
import { t } from '../i18n';
import { logService } from '../log/logService';
import { settingsService } from '../settings/settingsService.svelte';
import { runtimeService } from '../runtime/runtimeService.svelte';
import { formatRuntimeDownloadStatus } from '../runtime/runtimeDownloadStatus';
import { generateExtension } from '../extBuilder/scaffoldService';
import { buildJobStore } from '../extBuilder/ai-builder/buildJobStore.svelte';
import { ensureListening, startBuild } from '../extBuilder/ai-builder/orchestrator';
import { submitAnswer } from '../extBuilder/ai-builder/questionBridge';
import { sidecarClient } from '../extBuilder/ai-builder/sidecarClient';
import {
  listReadyBuilderProviders,
  pickDefaultBuilderProviderId,
} from '../extBuilder/ai-builder/providerSelection';
import { extBuilderRuntimeConsentStore } from '../extBuilder/ai-builder/runtimeConsentStore.svelte';
import {
  listCreatedExtensions,
  searchCreatedExtensions,
} from '../extBuilder/ai-builder/createdExtensions';
import { openInEditor } from '../extBuilder/ai-builder/openInEditor';
import { openTerminalAt } from '../extBuilder/ai-builder/openTerminal';
import { publishExtension } from '../extBuilder/ai-builder/publishExtension';

type ListenerRole = 'worker' | 'view';

interface Subscriber {
  extensionId: string;
  role: ListenerRole;
}

const buildStateSubscribers = new Map<string, Subscriber>();
let unlistenBuildJob: (() => void) | null = null;

const scaffoldProgressSubscribers = new Map<string, Subscriber>();

let extensionManagerRef: IExtensionManager | null = null;

export function setExtBuilderExtensionManager(manager: IExtensionManager): void {
  extensionManagerRef = manager;
}

function clonePlain<T>(value: T): T {
  // Unwrap Svelte 5 $state proxies so postMessage structuredClone succeeds.
  return JSON.parse(JSON.stringify(value)) as T;
}

function buildStateSnapshot(): AiBuildStateSnapshot {
  return {
    job: buildJobStore.job ? clonePlain(buildJobStore.job) : null,
    startingLabel: formatRuntimeDownloadStatus(
      runtimeService.downloadProgress,
      t('features.create_extension.view.starting'),
    ),
  };
}

function broadcastBuildState(): void {
  const snapshot = buildStateSnapshot();
  const delivered = new Set<string>();
  for (const sub of buildStateSubscribers.values()) {
    const targetKey = `${sub.extensionId}\0${sub.role}`;
    if (delivered.has(targetKey)) continue;
    delivered.add(targetKey);
    postToExtension(sub.extensionId, sub.role, {
      type: 'asyar:event:extBuilder:buildState',
      payload: snapshot,
    });
  }
}

function ensureBuildJobListener(): void {
  if (unlistenBuildJob) return;
  unlistenBuildJob = buildJobStore.subscribe(() => {
    broadcastBuildState();
  });
}

function broadcastScaffoldProgress(status: string): void {
  const delivered = new Set<string>();
  for (const sub of scaffoldProgressSubscribers.values()) {
    const targetKey = `${sub.extensionId}\0${sub.role}`;
    if (delivered.has(targetKey)) continue;
    delivered.add(targetKey);
    postToExtension(sub.extensionId, sub.role, {
      type: 'asyar:event:extBuilder:scaffoldProgress',
      payload: { status },
    });
  }
}

export const extBuilderService = {
  async pickDirectory(): Promise<string | null> {
    await setFocusLock(true);
    try {
      const selectedPath = await open({
        directory: true,
        multiple: false,
        title: t('features.create_extension.select_save_location'),
      });
      return typeof selectedPath === 'string' ? selectedPath : null;
    } finally {
      await setFocusLock(false);
    }
  },

  async scaffold(request: ScaffoldRequest): Promise<void> {
    await generateExtension({
      ...request,
      onProgress: (status) => broadcastScaffoldProgress(status),
    });
    if (extensionManagerRef) {
      try {
        await extensionManagerRef.reloadExtensions();
      } catch (err) {
        logService.error(`Failed to trigger reload after scaffold: ${err}`);
      }
    }
  },

  async subscribeScaffoldProgress(
    subscriberId: string,
    role: ListenerRole = 'view',
  ): Promise<string> {
    const subscriptionId = crypto.randomUUID();
    scaffoldProgressSubscribers.set(subscriptionId, { extensionId: subscriberId, role });
    return subscriptionId;
  },

  async unsubscribeScaffoldProgress(subscriptionId: string): Promise<void> {
    scaffoldProgressSubscribers.delete(subscriptionId);
  },

  async getBuildState(): Promise<AiBuildStateSnapshot> {
    return buildStateSnapshot();
  },

  async subscribeBuildState(subscriberId: string, role: ListenerRole = 'view'): Promise<string> {
    const subscriptionId = crypto.randomUUID();
    buildStateSubscribers.set(subscriptionId, { extensionId: subscriberId, role });
    ensureBuildJobListener();
    return subscriptionId;
  },

  async unsubscribeBuildState(subscriptionId: string): Promise<void> {
    buildStateSubscribers.delete(subscriptionId);
    if (buildStateSubscribers.size === 0 && unlistenBuildJob) {
      unlistenBuildJob();
      unlistenBuildJob = null;
    }
  },

  async listReadyProviders(): Promise<ReadyBuilderProvidersResponse> {
    try {
      const credStatus = await aiGetCredentialStatus();
      const ai = settingsService.getSettings()?.ai;
      const list = listReadyBuilderProviders(ai?.providers, credStatus);
      return {
        providers: list.map(({ id, label, needsClaudeRuntime }) => ({
          id,
          label,
          needsClaudeRuntime,
        })),
        defaultProviderId: pickDefaultBuilderProviderId(list, ai?.defaultAgentId),
      };
    } catch {
      return { providers: [], defaultProviderId: null };
    }
  },

  async startAiBuild(prompt: string, providerId?: string): Promise<AiBuildStartResult> {
    const activeStatus = buildJobStore.job?.status;
    if (activeStatus === 'working' || activeStatus === 'waiting') {
      return { ok: false, reason: 'A build is already in progress.' };
    }
    await ensureListening();
    return startBuild(prompt, providerId);
  },

  async answerQuestion(value: string): Promise<void> {
    await submitAnswer(value);
  },

  async cancelBuild(): Promise<void> {
    await sidecarClient.cancel();
  },

  async resetBuild(): Promise<void> {
    const activeStatus = buildJobStore.job?.status;
    if (activeStatus === 'working' || activeStatus === 'waiting') {
      await sidecarClient.cancel().catch(() => {});
    }
    buildJobStore.reset();
  },

  async approveRuntimes(runtimes: string[]): Promise<boolean> {
    if (runtimes.length === 0) return true;
    const needsClaude = runtimes.some((r) => r.toLowerCase() === 'claude');
    const missing = await extBuilderCheckRuntimes(needsClaude);
    const requested = missing.filter((m) => runtimes.includes(m.name));
    if (requested.length === 0) return true;
    return extBuilderRuntimeConsentStore.request(requested);
  },

  async listCreatedExtensions(): Promise<CreatedExtensionInfo[]> {
    return clonePlain(await listCreatedExtensions());
  },

  async searchCreatedExtensions(query: string): Promise<CreatedExtensionInfo[]> {
    return clonePlain(await searchCreatedExtensions(query));
  },

  async openInEditor(path: string): Promise<void> {
    await openInEditor(path);
  },

  async openTerminal(path: string, command?: string): Promise<void> {
    await openTerminalAt(path, command);
  },

  async publishExtension(path: string): Promise<void> {
    await publishExtension(path);
  },

  async scanSecrets(path: string): Promise<SecretScanResult> {
    const res = await scanForSecret(path, buildJobStore.buildSecret ?? '');
    return clonePlain(res);
  },
};
