### `UsageService` — Read local usage statistics and send explicit snapshots

**Runs in:** both (worker and view).

**Permissions:**

- `usage:read` for `getStats()`.
- `usage:send` for `sendNow()`. When usage sharing is off, the host asks the user to confirm before sending; the call resolves `null` if they decline.

`UsageService` exposes Asyar's local launch statistics (active days, total launches, and top-ranked commands) and lets an extension trigger a user-initiated usage snapshot upload.

```typescript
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
  /** Resolves `null` if the user declines the host confirmation. */
  sendNow(): Promise<number | null>;
}
```

**Usage:**

```typescript
import type { IUsageService } from 'asyar-sdk/contracts';

const usage = context.getService<IUsageService>('usage');
const stats = await usage.getStats();
const sentCount = await usage.sendNow();
```
