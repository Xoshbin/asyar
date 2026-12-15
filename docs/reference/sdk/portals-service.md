### `PortalsService` — Read, manage, import, and open saved portals

**Runs in:** both (worker and view).

**Permissions:**

- `portals:read` for `getAll()`, `getById()`, and `onChanged()`.
- `portals:manage` for `create()`, `update()`, `remove()`, `togglePin()`, `toggleHiddenInRootSearch()`, `importPortals()`, `importFromJsonDialog()`, `open()`, `execute()`, `fetchFavicon()`, and `pickPath()`.

`PortalsService` gives extensions access to Asyar's saved portals store, search index synchronization, placeholder template resolution, and favicon/path helpers.

```typescript
export interface IPortalsService {
  getAll(): Promise<PortalRecord[]>;
  getById(id: string): Promise<PortalRecord | null>;
  onChanged(callback: () => void): () => void;

  create(input: PortalCreateInput): Promise<PortalRecord>;
  update(id: string, changes: PortalUpdateChanges): Promise<PortalRecord | null>;
  remove(id: string): Promise<void>;
  togglePin(id: string): Promise<void>;
  toggleHiddenInRootSearch(id: string): Promise<void>;
  importPortals(items: PortalImportItem[]): Promise<PortalImportResult>;
  importFromJsonDialog(): Promise<PortalImportDialogResult>;
  open(id: string, opts?: PortalOpenOptions): Promise<void>;
  execute(id: string, args?: Record<string, unknown>): Promise<void>;
  fetchFavicon(url: string): Promise<string | null>;
  pickPath(kind: 'file' | 'json'): Promise<string | null>;
}
```

**Usage:**

```typescript
import type { IPortalsService } from 'asyar-sdk/contracts';

const portals = context.getService<IPortalsService>('portals');
const all = await portals.getAll();
const dispose = portals.onChanged(() => {
  void portals.getAll();
});
```
