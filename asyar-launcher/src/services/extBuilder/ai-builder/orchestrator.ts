import { t } from '../../../services/i18n';
import type { SidecarEvent } from './buildProtocol';
import { parseSidecarEvent } from './buildProtocol';
import { buildJobStore } from './buildJobStore.svelte';
import { presentQuestion } from './questionBridge';
import { finalizeBuild } from './finalizeBuild';
import { sidecarClient } from './sidecarClient';
import { resolveCapabilitySpecDir } from './buildPaths';
import { homeDir, join } from '@tauri-apps/api/path';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { logService } from '../../../services/log/logService';
import { extBuilderCheckRuntimes } from '../../../lib/ipc/extensionBuilderCommands';
import { aiGetCredentialStatus } from '../../../lib/ipc/commands';
import { extBuilderRuntimeConsentStore } from './runtimeConsentStore.svelte';
import { runtimeService } from '../../../services/runtime/runtimeService.svelte';
import { feedbackService } from '../../../services/feedback/feedbackService.svelte';
import { settingsService } from '../../../services/settings/settingsService.svelte';
import { listReadyBuilderProviders, pickDefaultBuilderProviderId } from './providerSelection';

const CALLER_EXT_ID = 'org.asyar.create-extension';

export async function handleEvent(ev: SidecarEvent): Promise<void> {
  switch (ev.kind) {
    case 'verdict': {
      if (!ev.possible) {
        buildJobStore.finishFailed({ step: 'feasibility', error: ev.reason, log: ev.reason });
        await feedbackService.sendBackgroundForSource(CALLER_EXT_ID, {
          title: t('features.create_extension.ai.cant_build'),
          body: ev.reason,
        });
        return;
      }
      buildJobStore.appendStep({
        label: t('features.create_extension.ai.feasible'),
        detail: ev.degradedNote,
      });
      return;
    }
    case 'step':
      buildJobStore.appendStep({ label: ev.label, detail: ev.detail });
      return;
    case 'ask':
      await presentQuestion({
        questionId: ev.questionId,
        prompt: ev.prompt,
        inputKind: ev.inputKind,
        placeholder: ev.placeholder,
      });
      return;
    case 'done': {
      try {
        const scan = await finalizeBuild(ev.path, ev.extensionId);
        if (scan.leaked) {
          buildJobStore.finishFailed({
            step: 'secret-guard',
            error: `Refused: hardcoded secret found in ${scan.path}`,
            log: `Secret found at ${scan.path}`,
          });
          await feedbackService.sendBackgroundForSource(CALLER_EXT_ID, {
            title: t('features.create_extension.ai.build_blocked'),
            body: t('features.create_extension.ai.secret_found'),
          });
          return;
        }
        buildJobStore.finishDone({
          extensionId: ev.extensionId,
          path: ev.path,
          smokeSummary: ev.smokeSummary,
        });
        await feedbackService.sendBackgroundForSource(CALLER_EXT_ID, {
          title: t('features.create_extension.ai.ready'),
          body: t('features.create_extension.ai.ready_body', {
            id: ev.extensionId,
            summary: ev.smokeSummary,
          }),
          actions: [
            {
              id: 'open',
              title: t('features.create_extension.act.open_editor'),
              commandId: 'build-with-ai',
              args: { buildId: 'current' },
            },
          ],
        });
      } catch (err) {
        buildJobStore.finishFailed({ step: 'finalize', error: String(err), log: String(err) });
        await feedbackService.sendBackgroundForSource(CALLER_EXT_ID, {
          title: t('features.create_extension.ai.build_failed'),
          body: `finalize: ${String(err)}`,
        });
      }
      return;
    }
    case 'fail':
      buildJobStore.finishFailed({ step: ev.step, error: ev.error, log: ev.log });
      await feedbackService.sendBackgroundForSource(CALLER_EXT_ID, {
        title: t('features.create_extension.ai.build_failed'),
        body: `${ev.step}: ${ev.error}`,
      });
      return;
  }
}

export interface StartResult {
  ok: boolean;
  reason?: string;
}

let unlisten: UnlistenFn | null = null;

export async function ensureListening(): Promise<void> {
  if (unlisten) return;
  unlisten = await listen<string>('asyar:ext-builder:event', (e) => {
    const ev = parseSidecarEvent(e.payload);
    if (!ev) {
      logService.warn(`[ext-builder] dropped unparseable event: ${e.payload}`);
      return;
    }
    void handleEvent(ev);
  });
}

export async function stopListening(): Promise<void> {
  if (unlisten) {
    unlisten();
    unlisten = null;
  }
}

/** Checks bun (and claude when needed), prompts once for combined consent, downloads
 * sequentially (not `Promise.all`) since progress events carry no
 * per-runtime discriminator to track which of N is active. */
async function ensureRuntimesReady(
  needsClaude: boolean,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const missing = await extBuilderCheckRuntimes(needsClaude);
  if (!missing || missing.length === 0) return { ok: true };

  const approved = await extBuilderRuntimeConsentStore.request(missing);
  if (!approved) return { ok: false, reason: 'Download declined.' };

  for (const r of missing) {
    const ok = await runtimeService.download(r.name);
    if (!ok) {
      void feedbackService.report({
        source: 'frontend',
        kind: 'ext_builder_runtime_download_failed',
        severity: 'error',
        retryable: true,
        developerDetail: `Failed to download the "${r.name}" runtime needed by the AI Extension Builder.`,
        context: { runtime: r.name },
      });
      return {
        ok: false,
        reason: `Failed to download ${r.name}. Try again from the AI Extension Builder.`,
      };
    }
  }
  return { ok: true };
}

export async function startBuild(
  prompt: string,
  selectedProviderId?: string,
): Promise<StartResult> {
  let credStatus;
  try {
    credStatus = await aiGetCredentialStatus();
  } catch {
    return {
      ok: false,
      reason: 'Failed to verify AI credential status. Please check Settings → AI.',
    };
  }

  const aiSettings = settingsService.getSettings()?.ai;
  const readyProviders = listReadyBuilderProviders(aiSettings?.providers, credStatus);

  // If no providers are explicitly configured in settings yet, keep the legacy
  // Anthropic credential check as a fallback.
  let chosen = selectedProviderId
    ? readyProviders.find((p) => p.id === selectedProviderId)
    : undefined;
  if (!chosen && !selectedProviderId) {
    const defaultId = pickDefaultBuilderProviderId(readyProviders, aiSettings?.defaultAgentId);
    if (defaultId) {
      chosen = readyProviders.find((p) => p.id === defaultId);
    }
  }

  let providerId = chosen?.id;
  let providerConfig = chosen?.config;
  let needsClaude = chosen?.needsClaudeRuntime ?? true;

  if (!chosen) {
    const hasEnabledProviders = Boolean(
      aiSettings?.providers && Object.values(aiSettings.providers).some((p) => p?.enabled),
    );
    if (
      !hasEnabledProviders &&
      !selectedProviderId &&
      credStatus.providers['anthropic'] === 'configured'
    ) {
      providerId = 'anthropic';
      needsClaude = true;
    } else {
      return {
        ok: false,
        reason:
          'No AI provider is configured. Connect a CLI tool or add an API key in Settings → AI.',
      };
    }
  }

  const runtimesReady = await ensureRuntimesReady(needsClaude);
  if (!runtimesReady.ok) {
    return { ok: false, reason: runtimesReady.reason };
  }

  await ensureListening();
  const baseDir = await join(await homeDir(), 'AsyarExtensions');
  const capabilitySpecDir = await resolveCapabilitySpecDir();
  buildJobStore.start(prompt, baseDir);
  let result;
  try {
    result = await sidecarClient.start({
      prompt,
      targetDir: baseDir,
      capabilitySpecDir,
      ...(providerId ? { providerId } : {}),
      ...(providerConfig ? { providerConfig } : {}),
    });
  } catch (error) {
    buildJobStore.finishFailed({
      step: 'spawn',
      error: 'Failed to start the build. Please try again.',
      log: `ext_builder_start invoke rejected: ${String(error)}`,
    });
    return { ok: false, reason: 'Failed to start the build. Please try again.' };
  }
  if (result.status === 'needsRuntimes') {
    // Defensive: ensureRuntimesReady() already confirmed both runtimes
    // above; only reachable if one vanished between that check and spawn.
    buildJobStore.finishFailed({
      step: 'runtime-check',
      error: 'A required runtime became unavailable. Please try again.',
      log: JSON.stringify(result.runtimes),
    });
    return { ok: false, reason: 'A required runtime became unavailable. Please try again.' };
  }
  return { ok: true };
}
