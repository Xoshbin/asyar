### `ScriptsService` — Read, manage, and run watched script commands

**Runs in:** both (worker and view).

**Permissions:**

- `scripts:read` for `getAll()`, `listDirectories()`, and `onChanged()`.
- `scripts:manage` for `pickDirectory()`, `addDirectory()`, `removeDirectory()`, `rescan()`, `makeExecutable()`, and `run()`.

`ScriptsService` exposes Asyar's host-managed script directory watcher, header parser, inline-mode scheduler, and run-tracked script execution.

```typescript
export interface IScriptsService {
  getAll(): Promise<ScriptScanReport>;
  listDirectories(): Promise<string[]>;
  onChanged(callback: () => void): () => void;

  pickDirectory(): Promise<string | null>;
  addDirectory(path: string): Promise<void>;
  removeDirectory(path: string): Promise<void>;
  rescan(): Promise<ScriptScanReport>;
  makeExecutable(path: string): Promise<void>;
  run(dynamicId: string, args?: Record<string, unknown>): Promise<void>;
}
```

**Usage:**

```typescript
import type { IScriptsService } from 'asyar-sdk/contracts';

const scripts = context.getService<IScriptsService>('scripts');
const report = await scripts.getAll();
const dispose = scripts.onChanged(() => {
  void scripts.getAll();
});
```
