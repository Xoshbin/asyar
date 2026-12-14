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

> **Note on `run()`**: If `args` is omitted for a script that declares arguments, the host opens the launcher's inline argument prompt and the `run()` promise resolves before execution begins. Do not treat promise resolution as confirmation that the script has started when calling without `args`.

**Usage:**

```typescript
import type { IScriptsService } from 'asyar-sdk/contracts';

const scripts = context.getService<IScriptsService>('scripts');
const report = await scripts.getAll();
const dispose = scripts.onChanged(() => {
  void scripts.getAll();
});
```
