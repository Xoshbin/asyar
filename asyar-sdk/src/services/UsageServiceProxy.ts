import { BaseServiceProxy } from './BaseServiceProxy';
import type { IUsageService, UsageStats } from '../contracts/usage';

/** SDK-side proxy for the host usage statistics service. */
export class UsageServiceProxy extends BaseServiceProxy implements IUsageService {
  async getStats(): Promise<UsageStats> {
    return this.invoke<UsageStats>('usage:getStats');
  }

  async sendNow(): Promise<number> {
    return this.invoke<number>('usage:sendNow');
  }
}
