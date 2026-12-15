import { BaseServiceProxy } from './BaseServiceProxy';
import type { IUsageService, UsageStats } from '../contracts/usage';

/**
 * The host may wait on a user confirmation dialog and then a 60s upload, so
 * the default 10s broker timeout is far too short for `sendNow()`.
 */
const SEND_NOW_TIMEOUT_MS = 5 * 60 * 1000 + 70_000;

/** SDK-side proxy for the host usage statistics service. */
export class UsageServiceProxy extends BaseServiceProxy implements IUsageService {
  async getStats(): Promise<UsageStats> {
    return this.invoke<UsageStats>('usage:getStats');
  }

  async sendNow(): Promise<number | null> {
    return this.invoke<number | null>('usage:sendNow', undefined, SEND_NOW_TIMEOUT_MS);
  }
}
