---
order: 5
---

### In-view search (all types)

When your extension's panel is open and `searchable: true`, the Asyar search bar becomes your extension's input field. Two messages are dispatched:

| Message              | When fired                                                                                | Payload                                                                |
| -------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `asyar:view:search`  | On every keystroke                                                                        | `{ query: string }`                                                    |
| `asyar:view:keydown` | On forwarded navigation/control keys                                                      | `{ key: string, shiftKey, ctrlKey, metaKey, altKey }` (`ViewKeyEvent`) |
| `asyar:view:submit`  | On Enter when not intercepted, the view is searchable, and the trimmed query is non-empty | `{ query: string }`                                                    |

Otherwise, Enter passes through without submitting. When the resolved extension
instance defines `onViewSubmit`, `viewManager.handleViewSubmit` invokes that
handler and the iframe does not receive `asyar:view:submit`. Submissions not
handled by `onViewSubmit` are forwarded to the iframe as `asyar:view:submit`.

**Refreshing when the launcher comes back.** A view stays mounted while the
launcher is hidden, so `onMount` does not run again when the user reopens it
on the same view. The launcher posts `asyar:view:shown` (no payload) to the
active view each time it comes back in front of the user; this does not depend
on `searchable`. Subscribe with `onShown` from `asyar-sdk/view` to reload data
that may have changed in the meantime. It is not sent for the first mount, and
hosts older than the one that introduced it never send it.

```ts
import { onShown } from 'asyar-sdk/view';

const unsubscribe = onShown(() => {
  void reloadItems();
});
```

**Typed SDK helpers (`asyar-sdk/view`):**

Use `onSearch` and `onKey` from `asyar-sdk/view` to subscribe to search queries and forwarded keydown events without manually parsing `window` `message` events. Both return an unsubscribe function and leave raw `window.addEventListener('message', ...)` listeners untouched:

```svelte
<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { onSearch, onKey, type ViewKeyEvent } from 'asyar-sdk/view';

  let query = $state('');
  let results = $state<string[]>([]);
  let unsubs: Array<() => void> = [];

  onMount(() => {
    unsubs = [
      onSearch((q) => {
        query = q;
        results = myData.filter((item) => item.includes(q));
      }),
      onKey((event: ViewKeyEvent) => {
        if (event.key === 'ArrowDown') {
          // Move selection
        }
      }),
    ];
  });

  onDestroy(() => {
    for (const unsub of unsubs) unsub();
  });
</script>
```

**Raw `message` listener (also supported for `asyar:view:submit`):**

```svelte
<script lang="ts">
  import { onMount, onDestroy } from 'svelte';

  let query = $state('');
  let results = $state<string[]>([]);

  function handleMessage(event: MessageEvent) {
    if (event.source !== window.parent) return;
    const { type, payload } = event.data;

    if (type === 'asyar:view:search') {
      query = payload?.query ?? '';
      // Filter or search your local data based on query
      results = myData.filter((item) => item.includes(query));
    }

    if (type === 'asyar:view:submit') {
      const submitted = payload?.query ?? '';
      if (submitted) handleSubmit(submitted);
    }
  }

  onMount(() => window.addEventListener('message', handleMessage));
  onDestroy(() => window.removeEventListener('message', handleMessage));

  function handleSubmit(value: string) {
    // e.g. send a chat message, run a search
  }
</script>
```
