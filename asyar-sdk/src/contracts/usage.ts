export interface UsageTopItem {
  id: string;
  label?: string | null;
  count: number;
}

export interface UsageStats {
  activeDays: number;
  totalLaunches: number;
  top: UsageTopItem[];
}

export interface IUsageService {
  getStats(): Promise<UsageStats>;
  /**
   * Send today's anonymous usage snapshot. When usage sharing is off the host
   * asks the user to confirm first. Resolves with the number of launch entries
   * sent, or `null` if the user declined.
   */
  sendNow(): Promise<number | null>;
}
