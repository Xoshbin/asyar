import {
  extBuilderStart,
  extBuilderAnswer,
  extBuilderCancel,
  type ExtBuilderStartResult,
} from '../../../lib/ipc/extensionBuilderCommands';
import type { ProviderConfig } from '../../../services/ai/IProviderPlugin';
import { serializeBuilderCommand, type BuilderCommand } from './buildProtocol';

export const sidecarClient = {
  async start(opts: {
    prompt: string;
    targetDir: string;
    capabilitySpecDir: string;
    providerId?: string;
    providerConfig?: ProviderConfig;
  }): Promise<ExtBuilderStartResult> {
    return extBuilderStart(opts);
  },
  async send(cmd: BuilderCommand): Promise<void> {
    await extBuilderAnswer(serializeBuilderCommand(cmd));
  },
  async cancel(): Promise<void> {
    await extBuilderCancel();
  },
};
