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
  sendNow(): Promise<number>;
}
