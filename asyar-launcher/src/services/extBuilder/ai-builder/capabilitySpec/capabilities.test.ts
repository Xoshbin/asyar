import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import capabilities from './capabilities.json';

// An Asyar extension may declare a permission only if the manifest validator
// accepts it. The authoritative declarable set is the union of two sources:
//
//   1. GET_REQUIRED_PERMISSIONS — the Rust IPC gate. Every entry is a
//      permission a sensitive Tauri command checks at the wire boundary.
//      Source: src-tauri/src/permissions.rs get_required_permission()
//
//   2. LAUNCHER_GATED_PERMISSIONS — permissions accepted by the CLI validator
//      but NOT in the Rust IPC gate above. e.g. tools:register lets an extension
//      expose AI tools; without it the feasibility gate would wrongly reject
//      every tool-exposing extension. store:read/store:write are inert legacy
//      slugs the validator still accepts (no gate, no SDK service behind them).
//      Source: asyar-sdk/cli/lib/manifest.ts VALID_PERMISSIONS (master list the
//      CLI validator enforces — it REJECTS any slug not present there).
//
// Their union is exactly the master VALID_PERMISSIONS list — the
// definitive set of permissions an extension may legally declare in manifest.json.
const GET_REQUIRED_PERMISSIONS = [
  'app:frontmost-watch',
  'application:read',
  'browser:bookmarks.read',
  'browser:history.read',
  'browser:page.read',
  'browser:page.write',
  'browser:tabs.read',
  'browser:tabs.write',
  'cache:read',
  'cache:write',
  'calendar:read',
  'calendar:write',
  'clipboard:read',
  'clipboard:write',
  'clipboard-history:capture',
  'clipboard-history:manage',
  'clipboard-history:read',
  'entitlements:read',
  'extension:invoke',
  'fs:read',
  'fs:watch',
  'fs:write',
  'media:control',
  'network',
  'network:secrets',
  'notes:read',
  'notes:write',
  'notes:manage',
  'notifications:send',
  'oauth:use',
  'power:inhibit',
  'preferences:read',
  'preferences:write',
  'process:kill',
  'process:read',
  'reminders:read',
  'reminders:write',
  'selection:read',
  'shell:open-url',
  'shell:spawn',
  'shortcuts:read',
  'shortcuts:run',
  'snippets:contribute',
  'snippets:read',
  'snippets:manage',
  'portals:read',
  'portals:manage',
  'scripts:read',
  'scripts:manage',
  'raycast-import:manage',
  'storage:read',
  'storage:write',
  'systemEvents:read',
  'timers:cancel',
  'timers:list',
  'timers:schedule',
  'usage:read',
  'usage:send',
  'window:manage',
];

const LAUNCHER_GATED_PERMISSIONS = [
  'feedback:announce',
  'runs:track',
  'store:read',
  'store:write',
  'tools:register',
];

const VALID_PERMISSIONS = [
  ...new Set([...GET_REQUIRED_PERMISSIONS, ...LAUNCHER_GATED_PERMISSIONS]),
];

describe('capabilities.json sync guard', () => {
  it('includes network:secrets for secret-reference authoring', () => {
    expect(capabilities.permissions).toContain('network:secrets');
  });
  it('lists only permissions an extension may legally declare', () => {
    for (const p of capabilities.permissions) {
      expect(VALID_PERMISSIONS).toContain(p);
    }
  });

  it('covers every declarable permission (no capability silently missing)', () => {
    for (const p of VALID_PERMISSIONS) {
      expect(capabilities.permissions).toContain(p);
    }
  });

  it('only allows the nine valid preference types', () => {
    const valid = [
      'textfield',
      'password',
      'number',
      'checkbox',
      'dropdown',
      'appPicker',
      'file',
      'directory',
      'aiModel',
    ];
    expect(capabilities.preferenceTypes.sort()).toEqual([...valid].sort());
  });

  it('ships a non-empty authoring guide alongside the JSON', () => {
    const md = readFileSync(resolve(__dirname, 'asyar-authoring.md'), 'utf-8');
    expect(md).toContain('textfield');
    expect(md).toContain('tools:register');
    expect(md.length).toBeGreaterThan(200);
  });

  it('keeps the packaged asyar-sdk agent skill in sync with the canonical spec', () => {
    const skillDir = resolve(__dirname, '../../../../../../asyar-sdk/skills/asyar-extension');
    const skillMd = readFileSync(resolve(skillDir, 'SKILL.md'), 'utf-8');
    expect(skillMd).toContain('name: asyar-extension');
    expect(skillMd).toContain('asyar validate');
    expect(skillMd).toContain('asyar dev');

    for (const file of ['asyar-authoring.md', 'capabilities.json']) {
      const canonical = readFileSync(resolve(__dirname, file), 'utf-8');
      const synced = readFileSync(resolve(skillDir, 'references', file), 'utf-8');
      expect(synced, `${file} drifted — run pnpm --filter asyar-sdk gen:agent-skill`).toBe(
        canonical,
      );
    }

    const manifestSource = readFileSync(
      resolve(__dirname, '../../../../../../asyar-sdk/cli/lib/manifest.ts'),
      'utf-8',
    );
    const match = manifestSource.match(
      /export const VALID_PERMISSIONS\s*=\s*\[([\s\S]*?)\]\s*as const;/,
    );
    expect(match).not.toBeNull();
    const expectedValidPermissions = [...match![1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    const syncedValid = JSON.parse(
      readFileSync(resolve(skillDir, 'references', 'valid-permissions.json'), 'utf-8'),
    ) as { permissions: string[] };
    expect(syncedValid.permissions).toEqual(expectedValidPermissions);
    expect(syncedValid.permissions).toContain('shell:open-path');
    expect(syncedValid.permissions).toContain('calculator:evaluate');
  });
});
