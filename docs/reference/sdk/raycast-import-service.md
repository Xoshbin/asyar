### `RaycastImportService` — Pick, parse, and import Raycast exports

**Runs in:** both (worker and view).

**Permission:** `raycast-import:manage`

`RaycastImportService` exposes the host's native `.rayconfig` decryption/parsing pipeline and conflict-checked import applier so extensions can import Raycast snippets, quicklinks (as portals), app/portal hotkeys, and aliases into Asyar. `parse(path, password?)` only accepts paths previously returned by `pickExportFile()`.

```typescript
export interface IRaycastImportService {
  pickExportFile(): Promise<string | null>;
  parse(path: string, password?: string): Promise<RaycastParseOutcome>;
  apply(
    bundle: RaycastImportBundle,
    selection: RaycastImportSelection,
  ): Promise<RaycastImportSummary>;
}
```

**Usage:**

```typescript
import type { IRaycastImportService } from 'asyar-sdk/contracts';

const raycastImport = context.getService<IRaycastImportService>('raycastImport');
const path = await raycastImport.pickExportFile();
if (path) {
  const outcome = await raycastImport.parse(path);
  if (outcome.status === 'ok') {
    const summary = await raycastImport.apply(outcome.bundle, {
      snippets: true,
      portals: true,
      shortcuts: true,
      aliases: true,
    });
  }
}
```
