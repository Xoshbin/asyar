import * as fs from 'node:fs';
import * as path from 'node:path';
import * as semver from 'semver';
import { isIP } from 'node:net';
import { KNOWN_RUNTIMES } from './knownRuntimes';

export type CommandMode = 'view' | 'background';

/** Mirrors `ManifestIcon` in `src/types/ExtensionType.ts`. */
export type ManifestIcon =
  string | { source: string; dark?: string; tint?: boolean } | { glyph: string; color: string };

export const ICON_TILE_COLORS = [
  'red',
  'orange',
  'green',
  'teal',
  'blue',
  'purple',
  'pink',
  'gray',
] as const;

/** First SDK whose launcher reads the object form of `icon`. */
export const ICON_OBJECT_MIN_SDK = '4.17.0';

export interface AsyarManifest {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  permissions?: string[];
  permissionArgs?: Record<string, unknown>;
  commands: ManifestCommand[];
  minAppVersion?: string;
  asyarSdk?: string;
  platforms?: string[];
  type?: 'theme' | 'extension';
  category?: string;
  searchable?: boolean;
  preferences?: PreferenceDeclaration[];
  /**
   * Tier 2 extensions that need an always-on headless worker (any command
   * with `mode: "background"`, or a searchable extension whose `search()`
   * runs headlessly) declare it via `background.main`. Points at the built
   * worker bundle, typically `dist/worker.js`.
   */
  background?: {
    main: string;
  };
  /**
   * On-demand sidecar runtimes (e.g. a future `yt-dlp`/`ffmpeg`) the
   * extension needs at runtime. Downloaded once and shared across
   * consumers; the install consent dialog shows their size alongside
   * permissions.
   */
  runtimes?: string[];
  /**
   * Walkthrough tasks this extension teaches. The launcher decides when each
   * is complete by watching real usage, so declaring a task requires no
   * completion code in the extension. Mirrors `WalkthroughTaskDecl` in
   * `src/contracts/walkthrough.ts` and the Rust `walkthrough` module.
   */
  walkthrough?: WalkthroughTask[];
  /**
   * Contributed web search engines.
   */
  webSearchEngines?: ManifestWebSearchEngine[];
  /**
   * Contributed web content scrapers / markdown readers.
   */
  webReaders?: ManifestWebReader[];
  /**
   * Contributed AI model & inference providers.
   */
  aiProviders?: ManifestAiProvider[];
  /**
   * Contributed remote / cloud file search providers.
   */
  fileSearchProviders?: ManifestFileSearchProvider[];
}

export interface ManifestFileSearchProvider {
  id: string;
  name: string;
  description?: string;
  icon?: string;
  requiresAuth?: boolean;
  defaultEnabled?: boolean;
}

export interface ManifestWebReader {
  id: string;
  name: string;
  description?: string;
  homepage?: string;
  requiresApiKey?: boolean;
  apiKeyOptional?: boolean;
  apiKeyPlaceholder?: string;
  apiKeyHelpUrl?: string;
  requiresBaseUrl?: boolean;
  baseUrlPlaceholder?: string;
  icon?: string;
}

export interface ManifestAiModel {
  id: string;
  name: string;
  contextWindow?: number;
  reasoningEfforts?: string[];
}

export interface ManifestAiProvider {
  id: string;
  name: string;
  description?: string;
  homepage?: string;
  requiresApiKey?: boolean;
  apiKeyOptional?: boolean;
  apiKeyPlaceholder?: string;
  apiKeyHelpUrl?: string;
  requiresBaseUrl?: boolean;
  baseUrlPlaceholder?: string;
  models?: ManifestAiModel[];
}

export interface ManifestWebSearchEngine {
  id: string;
  name: string;
  description?: string;
  homepage?: string;
  requiresApiKey?: boolean;
  apiKeyOptional?: boolean;
  apiKeyPlaceholder?: string;
  apiKeyHelpUrl?: string;
  requiresBaseUrl?: boolean;
  baseUrlPlaceholder?: string;
  icon?: string;
}

export type CompletionRule =
  | { type: 'launch'; target: string }
  | { type: 'count'; target: string; times?: number; distinctDays?: number }
  | { type: 'state'; probe: string; atLeast?: number }
  | { type: 'manual' };

export interface WalkthroughTask {
  id: string;
  title: string;
  summary?: string;
  body?: string;
  icon?: string;
  image?: string;
  order?: number;
  completion: CompletionRule;
}

export type PreferenceType =
  | 'textfield'
  | 'password'
  | 'number'
  | 'checkbox'
  | 'dropdown'
  | 'appPicker'
  | 'file'
  | 'directory'
  | 'aiModel';

export interface DropdownOption {
  value: string;
  title: string;
}

export interface AiModelRef {
  providerId: string;
  modelId: string;
}

export interface PreferenceDeclaration {
  name: string;
  type: PreferenceType;
  title: string;
  description?: string;
  required?: boolean;
  default?: string | number | boolean | AiModelRef;
  placeholder?: string;
  data?: DropdownOption[];
}

const VALID_PREFERENCE_TYPES: PreferenceType[] = [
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
const PREF_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/**
 * When editing this shape, also update:
 *   - asyar-sdk/src/types/CommandType.ts (SDK source of truth)
 *   - asyar-launcher/src-tauri/src/extensions/mod.rs (Rust manifest mirror; CommandArgument enum)
 */
export type CommandArgumentType = 'text' | 'password' | 'dropdown' | 'number';

export interface CommandArgumentDropdownOption {
  value: string;
  title: string;
}

export interface CommandArgument {
  name: string;
  type: CommandArgumentType;
  placeholder?: string;
  required?: boolean;
  default?: string | number;
  data?: CommandArgumentDropdownOption[];
  /** 'none' | 'default' | 'lastUsed'. Absent means 'lastUsed'. */
  seed?: string;
}

const VALID_ARGUMENT_TYPES: CommandArgumentType[] = ['text', 'password', 'dropdown', 'number'];
const VALID_ARGUMENT_SEEDS = ['none', 'default', 'lastUsed'];
const ARG_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const MAX_ARGUMENTS_PER_COMMAND = 3;

const VALID_COMMAND_MODES: CommandMode[] = ['view', 'background'];

/**
 * Per-option shape used by the dropdown variant of a searchbar accessory.
 * Mirrors the SDK's `SearchBarAccessoryDropdownOption` (see
 * `asyar-sdk/src/types/SearchBarAccessoryType.ts`); kept CLI-local to keep
 * the build's `rootDir` boundary clean, matching how `CommandArgument` is
 * mirrored here too.
 *
 * When editing this shape, also update:
 *   - asyar-sdk/src/types/SearchBarAccessoryType.ts (SDK source of truth)
 *   - asyar-launcher/src-tauri/src/extensions/mod.rs (Rust manifest mirror)
 */
export interface SearchBarAccessoryDropdownOption {
  value: string;
  title: string;
  /** Optional nested submenu options for in-place drill-down filtering. */
  children?: SearchBarAccessoryDropdownOption[];
  /** Optional explicit checkmark state (for multi-dimension filter menus). */
  selected?: boolean;
  /** Optional right-aligned hint/subtitle (e.g. currently active child filter or item count). */
  subtitle?: string;
}

/**
 * Manifest declaration for a per-command searchbar accessory. Only
 * `dropdown` is supported in v1; the discriminator field reserves room
 * for future types without breaking the schema shape.
 */
export interface SearchBarAccessoryManifestDeclaration {
  type: 'dropdown';
  default?: string;
  options: SearchBarAccessoryDropdownOption[];
}

export interface ManifestCommand {
  id: string;
  name: string;
  description: string;
  mode: CommandMode;
  /** Svelte component entry for mode="view" commands. Required when mode is "view". */
  component?: string;
  icon?: ManifestIcon;
  trigger?: string;
  searchable?: boolean;
  schedule?: {
    intervalSeconds: number;
  };
  preferences?: PreferenceDeclaration[];
  arguments?: CommandArgument[];
  searchBarAccessory?: SearchBarAccessoryManifestDeclaration;
  footerUnderlay?: boolean;
}

export interface ValidationError {
  field: string;
  message: string;
}

export const VALID_PERMISSIONS = [
  'clipboard:read',
  'clipboard:write',
  'clipboard-history:read',
  'clipboard-history:capture',
  'clipboard-history:manage',
  'store:read',
  'store:write',
  'notifications:send',
  'fs:read',
  'fs:write',
  'fs:watch',
  'shell:spawn',
  'shell:open-url',
  'shell:open-path',
  'network',
  'network:lan',
  'network:loopback',
  'network:secrets',
  'selection:read',
  'storage:read',
  'storage:write',
  'oauth:use',
  'extension:invoke',
  'cache:read',
  'cache:write',
  'window:manage',
  'screen:pick-color',
  'screen:capture',
  'calculator:evaluate',
  'application:read',
  'entitlements:read',
  'power:inhibit',
  'media:control',
  'calendar:read',
  'calendar:write',
  'reminders:read',
  'reminders:write',
  'shortcuts:read',
  'shortcuts:run',
  'systemEvents:read',
  'app:frontmost-watch',
  'timers:schedule',
  'timers:cancel',
  'timers:list',
  'preferences:read',
  'preferences:write',
  'feedback:announce',
  'tools:register',
  'snippets:contribute',
  'snippets:read',
  'snippets:manage',
  'portals:read',
  'portals:manage',
  'scripts:read',
  'scripts:manage',
  'raycast-import:manage',
  'usage:read',
  'usage:send',
  'extBuilder:read',
  'extBuilder:manage',
  'runs:track',
  'browser:tabs.read',
  'browser:tabs.write',
  'browser:bookmarks.read',
  'browser:history.read',
  'browser:page.read',
  'browser:page.write',
  'process:read',
  'process:kill',
  'files:search',
  'files:read',
  'files:search-provider',
  'notes:read',
  'notes:write',
  'notes:manage',
  'mcp',
  'ai',
  'ai:web-search',
  'ai:web-reader',
  'ai:provider',
] as const;

export const VALID_PLATFORMS = ['macos', 'windows', 'linux'] as const;

export const VALID_CATEGORIES = [
  'ai',
  'developer-tools',
  'design-tools',
  'productivity',
  'communication',
  'finance',
  'media',
  'utilities',
  'system',
  'theme',
  'other',
] as const;

/**
 * Generated from asyar-launcher's runtimes/catalog.fallback.json — see
 * scripts/generate-known-runtimes.mjs. Mirrors Rust's
 * `runtimes::catalog::known_names()`, which reads the same file.
 */
export const VALID_RUNTIMES = KNOWN_RUNTIMES;

export function readManifest(cwd: string): AsyarManifest {
  const manifestPath = path.join(cwd, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`manifest.json not found in ${cwd}`);
  }
  try {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  } catch {
    throw new Error('manifest.json is not valid JSON');
  }
}

function parseIpv4(value: string): bigint | null {
  const parts = value.split('.');
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => (/^(0|[1-9]\d{0,2})$/.test(part) ? Number(part) : -1));
  if (octets.some((part) => part < 0 || part > 255)) return null;
  return octets.reduce((result, part) => (result << 8n) | BigInt(part), 0n);
}

function parseIpv6(value: string): bigint | null {
  if (value.includes('.') || value.includes('%') || value.split('::').length > 2) return null;
  const [leftRaw, rightRaw] = value.split('::');
  const left = leftRaw ? leftRaw.split(':') : [];
  const right = rightRaw ? rightRaw.split(':') : [];
  if (!value.includes('::') && left.length !== 8) return null;
  if (value.includes('::') && left.length + right.length >= 8) return null;
  const groups = [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-fA-F]{1,4}$/.test(group))) {
    return null;
  }
  return groups.reduce((result, group) => (result << 16n) | BigInt(`0x${group}`), 0n);
}

function parsedIp(value: string): { bits: 32 | 128; number: bigint } | null {
  const version = isIP(value);
  if (version === 4) return { bits: 32, number: parseIpv4(value)! };
  if (version === 6) return { bits: 128, number: parseIpv6(value)! };
  return null;
}

function inCidr(value: bigint, network: bigint, bits: number, prefix: number): boolean {
  const mask = prefix === 0 ? 0n : ((1n << BigInt(bits)) - 1n) << BigInt(bits - prefix);
  return (value & mask) === (network & mask);
}

function unsafeOrNonLanIp(ip: { bits: 32 | 128; number: bigint }): boolean {
  if (ip.bits === 32) {
    const isPrivate =
      inCidr(ip.number, 0x0a000000n, 32, 8) ||
      inCidr(ip.number, 0xac100000n, 32, 12) ||
      inCidr(ip.number, 0xc0a80000n, 32, 16) ||
      inCidr(ip.number, 0x64400000n, 32, 10);
    const unsafe =
      inCidr(ip.number, 0x7f000000n, 32, 8) ||
      inCidr(ip.number, 0xa9fe0000n, 32, 16) ||
      inCidr(ip.number, 0xe0000000n, 32, 4) ||
      ip.number === 0x646464c8n;
    return !isPrivate || unsafe;
  }
  const uniqueLocal = inCidr(ip.number, 0xfc00n << 112n, 128, 7);
  const unsafe =
    ip.number === 1n ||
    inCidr(ip.number, 0xfe80n << 112n, 128, 10) ||
    inCidr(ip.number, 0xff00n << 112n, 128, 8) ||
    ip.number === parseIpv6('fd00:ec2::254');
  return !uniqueLocal || unsafe;
}

function validateLoopbackEndpoint(endpoint: string): string | null {
  const ipv6Match = /^\[([^\]]+)\]:(\d+)$/.exec(endpoint);
  const hostPortMatch = ipv6Match ?? /^([^:]+):(\d+)$/.exec(endpoint);
  if (!hostPortMatch) {
    return 'must be localhost:port, 127.x.y.z:port, or [::1]:port';
  }
  const host = hostPortMatch[1].trim().replace(/\.$/, '').toLowerCase();
  const port = Number(hostPortMatch[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return 'port must be between 1 and 65535';
  }
  if (host === 'localhost' || host === '::1') return null;
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (v4 && Number(v4[1]) === 127 && v4.slice(1).every((n) => Number(n) >= 0 && Number(n) <= 255)) {
    return null;
  }
  return 'must be a loopback address (localhost, 127.0.0.0/8, or [::1])';
}

function validateLanEndpoint(endpoint: string): string | null {
  let target: string;
  let portText: string;
  if (endpoint.startsWith('[')) {
    const close = endpoint.indexOf(']');
    if (close < 0 || endpoint[close + 1] !== ':') return 'must use [address/prefix]:port';
    target = endpoint.slice(1, close);
    portText = endpoint.slice(close + 2);
  } else {
    const colon = endpoint.lastIndexOf(':');
    if (colon < 1) return 'must include a port';
    target = endpoint.slice(0, colon);
    portText = endpoint.slice(colon + 1);
  }
  if (!/^\d+$/.test(portText) || Number(portText) < 1 || Number(portText) > 65535) {
    return 'has an invalid port';
  }
  const slash = target.indexOf('/');
  if (slash >= 0) {
    const address = target.slice(0, slash);
    const prefixText = target.slice(slash + 1);
    const ip = parsedIp(address);
    if (!ip || !/^\d+$/.test(prefixText)) return 'has an invalid CIDR';
    const prefix = Number(prefixText);
    if (prefix > ip.bits || !inCidr(ip.number, ip.number, ip.bits, prefix)) {
      return 'has an invalid CIDR';
    }
    const mask = prefix === 0 ? 0n : ((1n << BigInt(ip.bits)) - 1n) << BigInt(ip.bits - prefix);
    if ((ip.number & mask) !== ip.number) return 'CIDR must use its canonical network address';
    if (unsafeOrNonLanIp(ip)) return 'must be a private LAN CIDR';
    const unsafeProbes =
      ip.bits === 32
        ? [0x7f000001n, 0xa9fea9fen, 0x646464c8n, 0xeffffffan]
        : [1n, 0xfe80n << 112n, 0xff00n << 112n, parseIpv6('fd00:ec2::254')!];
    if (unsafeProbes.some((probe) => inCidr(probe, ip.number, ip.bits, prefix))) {
      return 'CIDR includes a blocked loopback, link-local, multicast, or metadata address';
    }
    return null;
  }
  const ip = parsedIp(target);
  if (ip) return unsafeOrNonLanIp(ip) ? 'must be a private LAN address' : null;
  try {
    const parsed = new URL(`http://${target}:1`);
    if (
      !parsed.hostname ||
      parsed.username ||
      parsed.password ||
      target.toLowerCase() === 'localhost'
    ) {
      return 'has an invalid host';
    }
  } catch {
    return 'has an invalid host';
  }
  return null;
}

export function validateManifest(manifest: AsyarManifest, cwd: string): ValidationError[] {
  const errors: ValidationError[] = [];
  const asUnknown = manifest as unknown as Record<string, unknown>;

  if (!manifest.id) {
    errors.push({ field: 'id', message: 'required' });
  } else if (!/^[a-z][a-z0-9\-]*(\.[a-z][a-z0-9\-]*)+$/.test(manifest.id)) {
    errors.push({
      field: 'id',
      message: 'must be dot-notation format: com.author.extensionname',
    });
  }

  if (!manifest.name) {
    errors.push({ field: 'name', message: 'required' });
  } else if (manifest.name.length < 2 || manifest.name.length > 50) {
    errors.push({ field: 'name', message: 'must be between 2 and 50 characters' });
  }

  if (!manifest.version) {
    errors.push({ field: 'version', message: 'required' });
  } else if (!semver.valid(manifest.version)) {
    errors.push({ field: 'version', message: 'must be valid semver (e.g., 1.0.0)' });
  }

  if (!manifest.description) {
    errors.push({ field: 'description', message: 'required' });
  } else if (manifest.description.length < 10 || manifest.description.length > 200) {
    errors.push({
      field: 'description',
      message: 'must be between 10 and 200 characters',
    });
  }

  if (!manifest.author) {
    errors.push({ field: 'author', message: 'required' });
  }

  if (manifest.permissions) {
    manifest.permissions.forEach((perm) => {
      if (!VALID_PERMISSIONS.includes(perm as (typeof VALID_PERMISSIONS)[number])) {
        const suggestion = VALID_PERMISSIONS.find((v) => v.includes(perm.split(':')[0]));
        errors.push({
          field: 'permissions',
          message: `"${perm}" is not a valid permission${
            suggestion ? `. Did you mean "${suggestion}"?` : ''
          }`,
        });
      }
    });
  }

  const lanArgs = manifest.permissionArgs?.['network:lan'];
  const declaresLan = manifest.permissions?.includes('network:lan') ?? false;
  if (declaresLan) {
    if (!manifest.permissions?.includes('network')) {
      errors.push({ field: 'permissions', message: '"network:lan" requires "network"' });
    }
    if (lanArgs !== undefined) {
      // Only validate when present; absent = user manages the allowlist in Settings
      if (
        !Array.isArray(lanArgs) ||
        lanArgs.length === 0 ||
        !lanArgs.every((entry): entry is string => typeof entry === 'string')
      ) {
        errors.push({
          field: 'permissionArgs.network:lan',
          message: 'must be a non-empty array of host-or-CIDR:port strings',
        });
      } else {
        for (const endpoint of lanArgs) {
          const reason = validateLanEndpoint(endpoint);
          if (reason) {
            errors.push({
              field: 'permissionArgs.network:lan',
              message: `"${endpoint}" ${reason}`,
            });
          }
        }
      }
    }
  } else if (lanArgs !== undefined) {
    errors.push({
      field: 'permissionArgs.network:lan',
      message: 'requires "network:lan" in permissions',
    });
  }

  const loopbackArgs = manifest.permissionArgs?.['network:loopback'];
  const declaresLoopback = manifest.permissions?.includes('network:loopback') ?? false;
  if (declaresLoopback) {
    if (!manifest.permissions?.includes('network')) {
      errors.push({ field: 'permissions', message: '"network:loopback" requires "network"' });
    }
    if (loopbackArgs !== undefined) {
      if (
        !Array.isArray(loopbackArgs) ||
        loopbackArgs.length === 0 ||
        !loopbackArgs.every((entry): entry is string => typeof entry === 'string')
      ) {
        errors.push({
          field: 'permissionArgs.network:loopback',
          message: 'must be a non-empty array of loopback host:port strings',
        });
      } else {
        for (const endpoint of loopbackArgs) {
          const reason = validateLoopbackEndpoint(endpoint);
          if (reason) {
            errors.push({
              field: 'permissionArgs.network:loopback',
              message: `"${endpoint}" ${reason}`,
            });
          }
        }
      }
    }
  } else if (loopbackArgs !== undefined) {
    errors.push({
      field: 'permissionArgs.network:loopback',
      message: 'requires "network:loopback" in permissions',
    });
  }

  if (manifest.runtimes) {
    manifest.runtimes.forEach((rt) => {
      if (!VALID_RUNTIMES.includes(rt as (typeof VALID_RUNTIMES)[number])) {
        const suggestion = VALID_RUNTIMES.find((v) => v.startsWith(rt[0]));
        errors.push({
          field: 'runtimes',
          message: `"${rt}" is not a valid runtime${
            suggestion ? `. Did you mean "${suggestion}"?` : ''
          }`,
        });
      }
    });
  }

  if (manifest.walkthrough) {
    errors.push(...validateWalkthrough(manifest.walkthrough));
  }

  // Legacy schema rejection — defunct fields surface a clear error so authors
  // upgrading from an older template get a pointer instead of a silent
  // pass-through.
  if (manifest.type !== undefined && manifest.type !== 'theme' && manifest.type !== 'extension') {
    errors.push({
      field: 'type',
      message: `legacy value "${String(manifest.type)}"; must be "extension" or "theme"`,
    });
  }
  if (asUnknown.defaultView !== undefined) {
    errors.push({
      field: 'defaultView',
      message: 'legacy field; remove and declare per-command "component" instead',
    });
  }
  if (asUnknown.main !== undefined) {
    errors.push({
      field: 'main',
      message: 'legacy field; declare headless workers via "background.main"',
    });
  }

  if (manifest.type === 'theme') {
    if (!fs.existsSync(path.join(cwd, 'theme.json'))) {
      errors.push({ field: 'theme.json', message: 'required for theme extensions' });
    }
  } else {
    if (!manifest.commands || manifest.commands.length === 0) {
      if (!manifest.background?.main) {
        errors.push({ field: 'commands', message: 'at least one command is required' });
      }
    } else {
      const seenCommandIds = new Set<string>();
      manifest.commands.forEach((cmd, i) => {
        if (cmd.id) {
          if (seenCommandIds.has(cmd.id)) {
            errors.push({
              field: `commands[${i}].id`,
              message: `duplicate command id "${cmd.id}"`,
            });
          } else {
            seenCommandIds.add(cmd.id);
          }
        }
        validateCommand(cmd, i, errors);
      });
    }

    const hasBackgroundCommand = (manifest.commands ?? []).some((c) => c.mode === 'background');
    const hasViewCommand = (manifest.commands ?? []).some((c) => c.mode === 'view');
    const declaresBackground = !!manifest.background?.main;

    if ((hasBackgroundCommand || manifest.searchable === true) && !declaresBackground) {
      errors.push({
        field: 'background.main',
        message: hasBackgroundCommand
          ? 'required when any command has mode="background"'
          : 'required when manifest declares searchable: true (search() runs in the headless worker)',
      });
    }

    if (hasViewCommand) {
      const hasViewHtml = fs.existsSync(path.join(cwd, 'view.html'));
      const hasViewSrc = [
        'src/view.ts',
        'src/view.tsx',
        'src/view.js',
        'src/view.jsx',
        'src/index.ts',
        'src/index.tsx',
      ].some((f) => fs.existsSync(path.join(cwd, f)));
      if (!hasViewHtml && !hasViewSrc) {
        errors.push({
          field: 'view',
          message:
            'no view entrypoint found in project root (expected view.html or src/view.{ts,tsx,js,jsx})',
        });
      }
    }

    if (declaresBackground) {
      const hasWorkerHtml = fs.existsSync(path.join(cwd, 'worker.html'));
      const hasWorkerSrc = [
        'src/worker.ts',
        'src/worker.js',
        'src/index.worker.ts',
        'src/main.worker.ts',
      ].some((f) => fs.existsSync(path.join(cwd, f)));
      const hasWorkerBundle = manifest.background?.main
        ? fs.existsSync(path.join(cwd, manifest.background.main))
        : false;
      if (!hasWorkerHtml && !hasWorkerSrc && !hasWorkerBundle) {
        errors.push({
          field: 'background.main',
          message: `worker entrypoint not found (expected ${manifest.background?.main ?? 'entry'}, src/worker.{ts,js}, or worker.html)`,
        });
      }
    }

    if (hasViewCommand || declaresBackground) {
      const hasViteConfig =
        fs.existsSync(path.join(cwd, 'vite.config.ts')) ||
        fs.existsSync(path.join(cwd, 'vite.config.js'));
      if (!hasViteConfig) {
        errors.push({
          field: 'vite.config',
          message: 'vite.config.ts or vite.config.js not found',
        });
      }
    }
  }

  if (manifest.asyarSdk !== undefined) {
    if (typeof manifest.asyarSdk !== 'string' || !semver.validRange(manifest.asyarSdk)) {
      errors.push({
        field: 'asyarSdk',
        message: `must be a valid semver range (e.g., "^1.2.0"), got: ${manifest.asyarSdk}`,
      });
    }
  }

  if (manifest.minAppVersion !== undefined) {
    if (typeof manifest.minAppVersion !== 'string' || !semver.valid(manifest.minAppVersion)) {
      errors.push({
        field: 'minAppVersion',
        message: `must be a valid semver version (e.g., "0.1.0"), got: ${manifest.minAppVersion}`,
      });
    }
  }

  if (manifest.platforms !== undefined) {
    if (!Array.isArray(manifest.platforms)) {
      errors.push({ field: 'platforms', message: 'must be an array' });
    } else {
      manifest.platforms.forEach((p) => {
        if (!VALID_PLATFORMS.includes(p as (typeof VALID_PLATFORMS)[number])) {
          errors.push({
            field: 'platforms',
            message: `"${p}" is not a valid platform. Valid values: ${VALID_PLATFORMS.join(', ')}`,
          });
        }
      });
    }
  }

  if (manifest.category !== undefined) {
    if (
      typeof manifest.category !== 'string' ||
      !VALID_CATEGORIES.includes(manifest.category as (typeof VALID_CATEGORIES)[number])
    ) {
      errors.push({
        field: 'category',
        message: `"${String(manifest.category)}" is not a valid category. Valid values: ${VALID_CATEGORIES.join(', ')}`,
      });
    }
  }

  errors.push(...validateIcons(manifest));
  errors.push(...validatePreferences(manifest.preferences, 'preferences'));
  errors.push(...validateWebSearchEngines(manifest.webSearchEngines, 'webSearchEngines', manifest));
  errors.push(...validateWebReaders(manifest.webReaders, 'webReaders', manifest));
  errors.push(...validateAiProviders(manifest.aiProviders, 'aiProviders', manifest));
  errors.push(
    ...validateFileSearchProviders(manifest.fileSearchProviders, 'fileSearchProviders', manifest),
  );
  (manifest.commands ?? []).forEach((cmd, i) => {
    errors.push(...validatePreferences(cmd.preferences, `commands[${i}].preferences`));
    errors.push(...validateArguments(cmd.arguments, `commands[${i}].arguments`));
    errors.push(
      ...validateRequireAnyOf(
        (cmd as unknown as Record<string, unknown>).requireAnyOf,
        cmd.arguments,
        `commands[${i}].requireAnyOf`,
      ),
    );
    errors.push(
      ...validateSearchBarAccessory(cmd.searchBarAccessory, `commands[${i}].searchBarAccessory`),
    );
  });

  return errors;
}

export interface ValidationWarning {
  field: string;
  message: string;
}

export interface LintResult {
  errors: ValidationError[];
  warnings: ValidationWarning[];
}

export function lintManifest(manifest: AsyarManifest, cwd: string): LintResult {
  const errors = validateManifest(manifest, cwd);
  const warnings: ValidationWarning[] = [];

  // Check README.md existence and substance
  const readmePath = path.join(cwd, 'README.md');
  if (!fs.existsSync(readmePath)) {
    warnings.push({
      field: 'README.md',
      message:
        'README.md not found in project root. Adding a README helps users learn how to use your extension in the Store.',
    });
  } else {
    try {
      const content = fs.readFileSync(readmePath, 'utf8').trim();
      if (content.length < 20) {
        warnings.push({
          field: 'README.md',
          message:
            'README.md is very short. Providing detailed usage instructions and examples improves your extension listing in the Store.',
        });
      }
    } catch {
      // ignore fs read error
    }
  }

  // Check icon
  const asRecord = manifest as unknown as Record<string, unknown>;
  if (!asRecord.icon) {
    warnings.push({
      field: 'icon',
      message:
        'No icon specified in manifest.json. Adding an icon helps users recognize your extension in search and the store.',
    });
  }

  // Check command argument placeholders
  (manifest.commands ?? []).forEach((cmd, i) => {
    (cmd.arguments ?? []).forEach((arg, ai) => {
      if (!arg.placeholder && (arg.type === 'text' || arg.type === 'number')) {
        warnings.push({
          field: `commands[${i}].arguments[${ai}].placeholder`,
          message: `Consider providing a placeholder for argument "${arg.name}" to guide users on expected format.`,
        });
      }
    });
  });

  // Check asyarSdk declaration
  if (!manifest.asyarSdk && manifest.type !== 'theme') {
    warnings.push({
      field: 'asyarSdk',
      message:
        'Consider adding "asyarSdk" to your manifest.json to declare SDK compatibility (e.g., "^1.2.0")',
    });
  }

  // Check category declaration
  if (!manifest.category && manifest.type !== 'theme') {
    warnings.push({
      field: 'category',
      message: `Consider adding "category" to your manifest.json for Store discovery (e.g., ${VALID_CATEGORIES.slice(0, 4).join(', ')}).`,
    });
  }

  return { errors, warnings };
}

const WALKTHROUGH_RULE_TYPES = ['launch', 'count', 'state', 'manual'];

/**
 * Mirrors `walkthrough::validate_declarations` in the launcher. Kept in step
 * by hand deliberately: these are structural rules on a small, stable schema,
 * and the launcher rejects anything that slips through at discovery time —
 * the CLI check exists to fail earlier, with a friendlier message.
 */
/** Same rules as `ManifestIcon` in the launcher's `src-tauri/src/icons.rs`. */
function validateIconValue(icon: unknown, field: string): ValidationError[] {
  if (icon === undefined || typeof icon === 'string') return [];
  if (typeof icon !== 'object' || icon === null || Array.isArray(icon)) {
    return [{ field, message: 'must be a string or an object' }];
  }
  const keys = Object.keys(icon);
  const unknown = keys.filter((k) => !['source', 'dark', 'tint', 'glyph', 'color'].includes(k));
  if (unknown.length > 0) {
    return [{ field, message: `unknown field(s): ${unknown.join(', ')}` }];
  }
  const o = icon as Record<string, unknown>;
  const imageForm = ['source', 'dark', 'tint'].some((k) => k in o);
  const tileForm = ['glyph', 'color'].some((k) => k in o);
  if (imageForm && tileForm) {
    return [{ field, message: 'use either { source, dark, tint } or { glyph, color }, not both' }];
  }
  if (imageForm) {
    if (typeof o.source !== 'string' || !o.source) {
      return [{ field: `${field}.source`, message: 'required' }];
    }
    if ('dark' in o && typeof o.dark !== 'string') {
      return [{ field: `${field}.dark`, message: 'must be a string' }];
    }
    if ('tint' in o && typeof o.tint !== 'boolean') {
      return [{ field: `${field}.tint`, message: 'must be a boolean' }];
    }
    return [];
  }
  if (tileForm) {
    if (typeof o.glyph !== 'string' || !o.glyph.trim()) {
      return [{ field: `${field}.glyph`, message: 'required' }];
    }
    if (!ICON_TILE_COLORS.includes(o.color as (typeof ICON_TILE_COLORS)[number])) {
      return [
        { field: `${field}.color`, message: `must be one of: ${ICON_TILE_COLORS.join(', ')}` },
      ];
    }
    return [];
  }
  return [{ field, message: 'needs { source } or { glyph, color }' }];
}

function validateIcons(manifest: AsyarManifest): ValidationError[] {
  type WithIcon = { icon?: unknown; actions?: { icon?: unknown }[] };
  const icons: [unknown, string][] = [];
  const collect = (owner: WithIcon, base: string) => {
    icons.push([owner.icon, `${base}icon`]);
    (Array.isArray(owner.actions) ? owner.actions : []).forEach((a, i) =>
      icons.push([a?.icon, `${base}actions[${i}].icon`]),
    );
  };
  collect(manifest as unknown as WithIcon, '');
  (manifest.commands ?? []).forEach((cmd, i) =>
    collect(cmd as unknown as WithIcon, `commands[${i}].`),
  );

  const errors = icons.flatMap(([icon, field]) => validateIconValue(icon, field));
  const usesObject = icons.find(([icon]) => typeof icon === 'object' && icon !== null);
  const minSdk =
    typeof manifest.asyarSdk === 'string' && semver.validRange(manifest.asyarSdk)
      ? semver.minVersion(manifest.asyarSdk)
      : null;
  if (usesObject && (!minSdk || semver.lt(minSdk, ICON_OBJECT_MIN_SDK))) {
    errors.push({
      field: 'asyarSdk',
      message: `${usesObject[1]} uses the object form, which needs "asyarSdk": "^${ICON_OBJECT_MIN_SDK}" or newer so older launchers skip this extension`,
    });
  }
  return errors;
}

function validateWalkthrough(tasks: WalkthroughTask[]): ValidationError[] {
  const errors: ValidationError[] = [];
  const seen = new Set<string>();

  tasks.forEach((task, i) => {
    const base = `walkthrough[${i}]`;

    if (!task.id || !task.id.trim()) {
      errors.push({ field: `${base}.id`, message: 'required' });
    } else {
      if (!/^[A-Za-z0-9._-]+$/.test(task.id)) {
        errors.push({
          field: `${base}.id`,
          message: "may only contain letters, digits, '-', '_' and '.'",
        });
      }
      if (seen.has(task.id)) {
        errors.push({ field: `${base}.id`, message: `duplicate task id "${task.id}"` });
      }
      seen.add(task.id);
    }

    if (!task.title || !task.title.trim()) {
      errors.push({ field: `${base}.title`, message: 'required' });
    }

    const rule = task.completion;
    if (!rule || typeof rule.type !== 'string') {
      errors.push({ field: `${base}.completion`, message: 'required' });
      return;
    }
    if (!WALKTHROUGH_RULE_TYPES.includes(rule.type)) {
      errors.push({
        field: `${base}.completion.type`,
        message: `"${rule.type}" is not a valid rule; must be one of ${WALKTHROUGH_RULE_TYPES.join(', ')}`,
      });
      return;
    }
    if ((rule.type === 'launch' || rule.type === 'count') && !rule.target?.trim()) {
      errors.push({ field: `${base}.completion.target`, message: 'required' });
    }
    if (rule.type === 'state' && !rule.probe?.trim()) {
      errors.push({ field: `${base}.completion.probe`, message: 'required' });
    }
  });

  return errors;
}

function validateCommand(cmd: ManifestCommand, i: number, errors: ValidationError[]): void {
  const cmdRaw = cmd as unknown as Record<string, unknown>;
  const base = `commands[${i}]`;

  if (!cmd.id) {
    errors.push({ field: `${base}.id`, message: 'required' });
  } else if (!/^[a-zA-Z0-9_-]+$/.test(cmd.id)) {
    errors.push({
      field: `${base}.id`,
      message: 'must be alphanumeric with hyphens or underscores (e.g., "caffeinate-until")',
    });
  }

  if (!cmd.name) {
    errors.push({ field: `${base}.name`, message: 'required' });
  } else if (cmd.name.length < 2 || cmd.name.length > 50) {
    errors.push({ field: `${base}.name`, message: 'must be between 2 and 50 characters' });
  }

  if (!cmd.description) {
    errors.push({ field: `${base}.description`, message: 'required' });
  } else if (cmd.description.length < 5 || cmd.description.length > 200) {
    errors.push({
      field: `${base}.description`,
      message: 'must be between 5 and 200 characters',
    });
  }

  if (cmd.trigger !== undefined) {
    if (typeof cmd.trigger !== 'string' || !/^[a-z0-9_-]+$/i.test(cmd.trigger)) {
      errors.push({
        field: `${base}.trigger`,
        message:
          'must be a single non-empty keyword using only A-Z, a-z, 0-9, "_" or "-" (e.g., "search-cep"); spaces and keyword lists are not allowed',
      });
    }
  }

  if (cmdRaw.resultType !== undefined) {
    errors.push({
      field: `${base}.resultType`,
      message: 'legacy field; replace with "mode" ("view" or "background")',
    });
  }
  if (cmdRaw.view !== undefined) {
    errors.push({
      field: `${base}.view`,
      message: 'legacy field; use "component" instead (required when mode="view")',
    });
  }

  if (cmd.mode === undefined) {
    errors.push({
      field: `${base}.mode`,
      message: 'required — must be "view" or "background"',
    });
  } else if (!VALID_COMMAND_MODES.includes(cmd.mode)) {
    errors.push({
      field: `${base}.mode`,
      message: `invalid mode "${String(cmd.mode)}"; must be one of: ${VALID_COMMAND_MODES.join(', ')}`,
    });
  }

  if (cmd.mode === 'view' && !cmd.component) {
    errors.push({
      field: `${base}.component`,
      message: 'required when mode is "view" — names the Svelte component entry',
    });
  }

  if (cmd.schedule) {
    const schedule = cmd.schedule;
    const intField = `${base}.schedule.intervalSeconds`;
    if (
      typeof schedule.intervalSeconds !== 'number' ||
      !Number.isInteger(schedule.intervalSeconds) ||
      schedule.intervalSeconds < 1
    ) {
      errors.push({ field: intField, message: 'intervalSeconds must be a positive integer' });
    } else if (schedule.intervalSeconds < 10) {
      errors.push({
        field: intField,
        message: `Minimum schedule interval is 10 seconds, got ${schedule.intervalSeconds}`,
      });
    } else if (schedule.intervalSeconds > 86400) {
      errors.push({
        field: intField,
        message: `Maximum schedule interval is 86400 seconds (24 hours), got ${schedule.intervalSeconds}`,
      });
    }

    if (cmd.mode !== 'background') {
      errors.push({
        field: `${base}.schedule`,
        message: 'Scheduled commands must have mode "background"',
      });
    }
  }

  if (cmd.searchBarAccessory && cmd.mode !== undefined && cmd.mode !== 'view') {
    errors.push({
      field: `${base}.searchBarAccessory`,
      message: `searchBarAccessory is only valid on mode="view" commands (got mode="${cmd.mode}")`,
    });
  }

  if (cmd.footerUnderlay !== undefined && typeof cmd.footerUnderlay !== 'boolean') {
    errors.push({ field: `${base}.footerUnderlay`, message: 'footerUnderlay must be a boolean' });
  } else if (cmd.footerUnderlay && cmd.mode !== undefined && cmd.mode !== 'view') {
    errors.push({
      field: `${base}.footerUnderlay`,
      message: `footerUnderlay is only valid on mode="view" commands (got mode="${cmd.mode}")`,
    });
  }

  if (cmd.searchable !== undefined && typeof cmd.searchable !== 'boolean') {
    errors.push({
      field: `${base}.searchable`,
      message: 'must be a boolean',
    });
  }
}

/**
 * Cross-validate a command's `requireAnyOf` group against its arguments. The
 * group means "at least one of these carries a user value", so it only makes
 * sense over two or more real, non-`required` arguments. Mirrors the host-side
 * `validate_require_any_of` in `extensions/mod.rs`.
 */
export function validateRequireAnyOf(
  group: unknown,
  args: CommandArgument[] | undefined,
  pathPrefix: string,
): ValidationError[] {
  const errors: ValidationError[] = [];
  if (group === undefined) return errors;
  if (!Array.isArray(group) || group.some((n) => typeof n !== 'string')) {
    errors.push({ field: pathPrefix, message: 'requireAnyOf must be an array of argument names' });
    return errors;
  }

  const declared = new Set((args ?? []).map((a) => a.name));
  const seen = new Set<string>();
  for (const name of group as string[]) {
    if (!declared.has(name)) {
      errors.push({
        field: pathPrefix,
        message: `requireAnyOf names '${name}', which is not a declared argument`,
      });
      continue;
    }
    if (seen.has(name)) {
      errors.push({ field: pathPrefix, message: `requireAnyOf lists '${name}' more than once` });
      continue;
    }
    seen.add(name);
    if ((args ?? []).find((a) => a.name === name)?.required) {
      errors.push({
        field: pathPrefix,
        message: `requireAnyOf lists '${name}', which is already required — a required argument must always be filled, so it cannot be one of several alternatives`,
      });
    }
  }
  if (errors.length === 0 && seen.size < 2) {
    errors.push({
      field: pathPrefix,
      message: 'requireAnyOf needs at least two arguments; with one, mark it required instead',
    });
  }
  return errors;
}

export function validateArguments(
  args: CommandArgument[] | undefined,
  pathPrefix: string,
): ValidationError[] {
  const errors: ValidationError[] = [];
  if (!args) return errors;
  if (!Array.isArray(args)) {
    errors.push({ field: pathPrefix, message: 'arguments must be an array' });
    return errors;
  }

  if (args.length > MAX_ARGUMENTS_PER_COMMAND) {
    errors.push({
      field: pathPrefix,
      message: `a command can declare at most ${MAX_ARGUMENTS_PER_COMMAND} arguments (got ${args.length})`,
    });
  }

  const seen = new Set<string>();
  let sawOptional = false;
  args.forEach((a, i) => {
    const base = `${pathPrefix}[${i}]`;

    if (!a.name || typeof a.name !== 'string') {
      errors.push({ field: `${base}.name`, message: 'name is required' });
    } else if (!ARG_NAME_RE.test(a.name)) {
      errors.push({
        field: `${base}.name`,
        message: `name '${a.name}' must match /^[a-zA-Z_][a-zA-Z0-9_]*$/`,
      });
    } else if (seen.has(a.name)) {
      errors.push({ field: `${base}.name`, message: `Duplicate argument name '${a.name}'` });
    } else {
      seen.add(a.name);
    }

    if (!a.type) {
      errors.push({ field: `${base}.type`, message: 'type is required' });
    } else if (!VALID_ARGUMENT_TYPES.includes(a.type)) {
      const hint =
        (a.type as string) === 'textfield'
          ? '. Use "type": "text" for a text argument; "textfield" is a preference type.'
          : '';
      errors.push({
        field: `${base}.type`,
        message: `Unknown argument type '${
          a.type
        }'. Must be one of: ${VALID_ARGUMENT_TYPES.join(', ')}${hint}`,
      });
    }

    const seed = (a as unknown as Record<string, unknown>).seed;
    if (seed !== undefined && !VALID_ARGUMENT_SEEDS.includes(seed as string)) {
      errors.push({
        field: `${base}.seed`,
        message: `Unknown seed '${String(seed)}'. Must be one of: ${VALID_ARGUMENT_SEEDS.join(', ')}`,
      });
    }
    // A password is never written to storage, so it is always seeded 'none'.
    if (a.type === 'password') {
      if (a.default !== undefined) {
        errors.push({
          field: `${base}.default`,
          message: 'a password is never remembered, so it cannot declare a default',
        });
      }
      if (seed !== undefined && seed !== 'none') {
        errors.push({
          field: `${base}.seed`,
          message: "a password is always seeded 'none' and cannot be remembered",
        });
      }
    }

    const isRequired = a.required === true;
    if (sawOptional && isRequired) {
      errors.push({
        field: base,
        message: `required argument '${a.name}' cannot follow an optional argument`,
      });
    }
    if (!isRequired) sawOptional = true;

    if (a.type === 'dropdown') {
      if (!a.data || !Array.isArray(a.data) || a.data.length === 0) {
        errors.push({
          field: `${base}.data`,
          message: 'dropdown requires non-empty data array',
        });
      } else {
        a.data.forEach((d, di) => {
          if (!d || !d.value || !d.title) {
            errors.push({
              field: `${base}.data[${di}]`,
              message: 'each dropdown option needs value and title',
            });
          }
        });
        if (a.default !== undefined) {
          const defaultStr = String(a.default);
          if (!a.data.some((d) => d && d.value === defaultStr)) {
            errors.push({
              field: `${base}.default`,
              message: `default '${defaultStr}' not in data[]`,
            });
          }
        }
      }
    }

    if (a.default !== undefined) {
      if (a.type === 'number' && typeof a.default !== 'number') {
        errors.push({ field: `${base}.default`, message: 'number default must be a number' });
      } else if ((a.type === 'text' || a.type === 'password') && typeof a.default !== 'string') {
        errors.push({
          field: `${base}.default`,
          message: `${a.type} default must be a string`,
        });
      }
    }
  });

  return errors;
}

export function validateSearchBarAccessory(
  acc: SearchBarAccessoryManifestDeclaration | undefined,
  pathPrefix: string,
): ValidationError[] {
  const errors: ValidationError[] = [];
  if (!acc) return errors;

  const accRaw = acc as unknown as Record<string, unknown>;

  if (acc.type !== 'dropdown') {
    errors.push({
      field: `${pathPrefix}.type`,
      message: `searchBarAccessory.type must be 'dropdown' (got '${String(acc.type)}')`,
    });
    // Continue validating other fields so authors see all problems at once.
  }

  if (!Array.isArray(acc.options)) {
    errors.push({
      field: `${pathPrefix}.options`,
      message: 'searchBarAccessory.options must be a non-empty array',
    });
    return errors;
  }
  if (acc.options.length === 0) {
    errors.push({
      field: `${pathPrefix}.options`,
      message: 'searchBarAccessory.options must be a non-empty array',
    });
  }

  acc.options.forEach((o, i) => {
    if (!o || typeof o !== 'object') {
      errors.push({
        field: `${pathPrefix}.options[${i}]`,
        message: 'each option must be an object with string `value` and `title`',
      });
      return;
    }
    if (typeof o.value !== 'string' || typeof o.title !== 'string') {
      errors.push({
        field: `${pathPrefix}.options[${i}]`,
        message: 'each option requires string `value` and `title`',
      });
    }
  });

  const hasValue = (options: SearchBarAccessoryDropdownOption[]): boolean =>
    options.some(
      (o) =>
        o &&
        (Array.isArray(o.children) && o.children.length > 0
          ? hasValue(o.children)
          : typeof o.value === 'string' && o.value === acc.default),
    );

  if (accRaw.default !== undefined) {
    if (typeof acc.default !== 'string') {
      errors.push({
        field: `${pathPrefix}.default`,
        message: 'default must be a string',
      });
    } else if (acc.options.length > 0 && !hasValue(acc.options)) {
      errors.push({
        field: `${pathPrefix}.default`,
        message: `default '${acc.default}' is not in options`,
      });
    }
  }

  return errors;
}

export function validateWebSearchEngines(
  engines: unknown,
  fieldPrefix: string,
  manifest: AsyarManifest,
): ValidationError[] {
  const errors: ValidationError[] = [];
  if (engines === undefined) return errors;
  if (!Array.isArray(engines) || engines.length === 0) {
    errors.push({ field: fieldPrefix, message: 'must be a non-empty array' });
    return errors;
  }
  if (manifest.type === 'theme') {
    errors.push({
      field: fieldPrefix,
      message: 'Theme extensions must not declare webSearchEngines',
    });
    return errors;
  }
  if (!manifest.background?.main) {
    errors.push({
      field: 'background.main',
      message:
        'required when manifest declares webSearchEngines (search engines run in the headless worker)',
    });
  }
  const perms = manifest.permissions ?? [];
  if (!perms.includes('network')) {
    errors.push({
      field: 'permissions',
      message: 'manifest with webSearchEngines requires the "network" permission',
    });
  }
  if (!perms.includes('ai:web-search')) {
    errors.push({
      field: 'permissions',
      message: 'manifest with webSearchEngines requires the "ai:web-search" permission',
    });
  }
  const seenIds = new Set<string>();
  const idRe = /^[a-z0-9_-]{1,64}$/;
  engines.forEach((item, i) => {
    const p = `${fieldPrefix}[${i}]`;
    if (!item || typeof item !== 'object') {
      errors.push({ field: p, message: 'must be an object' });
      return;
    }
    const e = item as Record<string, unknown>;
    if (typeof e.id !== 'string' || !idRe.test(e.id)) {
      errors.push({ field: `${p}.id`, message: 'must match /^[a-z0-9_-]{1,64}$/' });
    } else if (seenIds.has(e.id)) {
      errors.push({ field: `${p}.id`, message: `duplicate engine id "${e.id}"` });
    } else {
      seenIds.add(e.id);
    }
    if (typeof e.name !== 'string' || e.name.trim().length === 0) {
      errors.push({ field: `${p}.name`, message: 'required and must be non-empty' });
    }
    if (typeof e.homepage === 'string' && !/^https?:\/\//.test(e.homepage)) {
      errors.push({ field: `${p}.homepage`, message: 'must start with http:// or https://' });
    }
    if (typeof e.apiKeyHelpUrl === 'string' && !/^https?:\/\//.test(e.apiKeyHelpUrl)) {
      errors.push({ field: `${p}.apiKeyHelpUrl`, message: 'must start with http:// or https://' });
    }
  });
  return errors;
}

export function validateWebReaders(
  readers: unknown,
  fieldPrefix: string,
  manifest: AsyarManifest,
): ValidationError[] {
  const errors: ValidationError[] = [];
  if (readers === undefined) return errors;
  if (!Array.isArray(readers) || readers.length === 0) {
    errors.push({ field: fieldPrefix, message: 'must be a non-empty array' });
    return errors;
  }
  if (manifest.type === 'theme') {
    errors.push({
      field: fieldPrefix,
      message: 'Theme extensions must not declare webReaders',
    });
    return errors;
  }
  if (!manifest.background?.main) {
    errors.push({
      field: 'background.main',
      message:
        'required when manifest declares webReaders (web readers run in the headless worker)',
    });
  }
  const perms = manifest.permissions ?? [];
  if (!perms.includes('network')) {
    errors.push({
      field: 'permissions',
      message: 'manifest with webReaders requires the "network" permission',
    });
  }
  if (!perms.includes('ai:web-reader')) {
    errors.push({
      field: 'permissions',
      message: 'manifest with webReaders requires the "ai:web-reader" permission',
    });
  }
  const seenIds = new Set<string>();
  const idRe = /^[a-z0-9_-]{1,64}$/;
  readers.forEach((item, i) => {
    const p = `${fieldPrefix}[${i}]`;
    if (!item || typeof item !== 'object') {
      errors.push({ field: p, message: 'must be an object' });
      return;
    }
    const r = item as Record<string, unknown>;
    if (typeof r.id !== 'string' || !idRe.test(r.id)) {
      errors.push({ field: `${p}.id`, message: 'must match /^[a-z0-9_-]{1,64}$/' });
    } else if (seenIds.has(r.id)) {
      errors.push({ field: `${p}.id`, message: `duplicate reader id "${r.id}"` });
    } else {
      seenIds.add(r.id);
    }
    if (typeof r.name !== 'string' || r.name.trim().length === 0) {
      errors.push({ field: `${p}.name`, message: 'required and must be non-empty' });
    }
    if (typeof r.homepage === 'string' && !/^https?:\/\//.test(r.homepage)) {
      errors.push({ field: `${p}.homepage`, message: 'must start with http:// or https://' });
    }
    if (typeof r.apiKeyHelpUrl === 'string' && !/^https?:\/\//.test(r.apiKeyHelpUrl)) {
      errors.push({ field: `${p}.apiKeyHelpUrl`, message: 'must start with http:// or https://' });
    }
  });
  return errors;
}

export function validateAiProviders(
  providers: unknown,
  fieldPrefix: string,
  manifest: AsyarManifest,
): ValidationError[] {
  const errors: ValidationError[] = [];
  if (providers === undefined) return errors;
  if (!Array.isArray(providers) || providers.length === 0) {
    errors.push({ field: fieldPrefix, message: 'must be a non-empty array' });
    return errors;
  }
  if (manifest.type === 'theme') {
    errors.push({
      field: fieldPrefix,
      message: 'Theme extensions must not declare aiProviders',
    });
    return errors;
  }
  if (!manifest.background?.main) {
    errors.push({
      field: 'background.main',
      message:
        'required when manifest declares aiProviders (inference providers run in the headless worker)',
    });
  }
  const perms = manifest.permissions ?? [];
  if (!perms.includes('network')) {
    errors.push({
      field: 'permissions',
      message: 'manifest with aiProviders requires the "network" permission',
    });
  }
  if (!perms.includes('ai:provider')) {
    errors.push({
      field: 'permissions',
      message: 'manifest with aiProviders requires the "ai:provider" permission',
    });
  }
  const seenIds = new Set<string>();
  const idRe = /^[a-z0-9_-]{1,64}$/;
  providers.forEach((item, i) => {
    const p = `${fieldPrefix}[${i}]`;
    if (!item || typeof item !== 'object') {
      errors.push({ field: p, message: 'must be an object' });
      return;
    }
    const prov = item as Record<string, unknown>;
    if (typeof prov.id !== 'string' || !idRe.test(prov.id)) {
      errors.push({ field: `${p}.id`, message: 'must match /^[a-z0-9_-]{1,64}$/' });
    } else if (seenIds.has(prov.id)) {
      errors.push({ field: `${p}.id`, message: `duplicate provider id "${prov.id}"` });
    } else {
      seenIds.add(prov.id);
    }
    if (typeof prov.name !== 'string' || prov.name.trim().length === 0) {
      errors.push({ field: `${p}.name`, message: 'required and must be non-empty' });
    }
    if (typeof prov.homepage === 'string' && !/^https?:\/\//.test(prov.homepage)) {
      errors.push({ field: `${p}.homepage`, message: 'must start with http:// or https://' });
    }
    if (typeof prov.apiKeyHelpUrl === 'string' && !/^https?:\/\//.test(prov.apiKeyHelpUrl)) {
      errors.push({ field: `${p}.apiKeyHelpUrl`, message: 'must start with http:// or https://' });
    }
    if (prov.models !== undefined) {
      if (!Array.isArray(prov.models)) {
        errors.push({ field: `${p}.models`, message: 'must be an array of models' });
      } else {
        const seenModelIds = new Set<string>();
        prov.models.forEach((m, mi) => {
          const mp = `${p}.models[${mi}]`;
          if (!m || typeof m !== 'object') {
            errors.push({ field: mp, message: 'must be an object' });
            return;
          }
          const modelObj = m as Record<string, unknown>;
          if (typeof modelObj.id !== 'string' || modelObj.id.trim().length === 0) {
            errors.push({ field: `${mp}.id`, message: 'required and must be non-empty' });
          } else if (seenModelIds.has(modelObj.id)) {
            errors.push({ field: `${mp}.id`, message: `duplicate model id "${modelObj.id}"` });
          } else {
            seenModelIds.add(modelObj.id);
          }
          if (typeof modelObj.name !== 'string' || modelObj.name.trim().length === 0) {
            errors.push({ field: `${mp}.name`, message: 'required and must be non-empty' });
          }
        });
      }
    }
  });
  return errors;
}

export function validatePreferences(
  prefs: PreferenceDeclaration[] | undefined,
  pathPrefix: string,
): ValidationError[] {
  const errors: ValidationError[] = [];
  if (!prefs) return errors;
  if (!Array.isArray(prefs)) {
    errors.push({ field: pathPrefix, message: 'preferences must be an array' });
    return errors;
  }

  const seen = new Set<string>();
  prefs.forEach((p, i) => {
    const base = `${pathPrefix}[${i}]`;

    if (!p.name || typeof p.name !== 'string') {
      errors.push({ field: `${base}.name`, message: 'name is required' });
    } else if (!PREF_NAME_RE.test(p.name)) {
      errors.push({
        field: `${base}.name`,
        message: `name '${p.name}' must match /^[a-zA-Z_][a-zA-Z0-9_]*$/`,
      });
    } else if (seen.has(p.name)) {
      errors.push({ field: `${base}.name`, message: `Duplicate preference name '${p.name}'` });
    } else {
      seen.add(p.name);
    }

    if (!p.type) {
      errors.push({ field: `${base}.type`, message: 'type is required' });
    } else if (!VALID_PREFERENCE_TYPES.includes(p.type)) {
      const hint =
        (p.type as string) === 'text'
          ? '. Use "type": "textfield" for a text preference; "text" is a command argument type.'
          : '';
      errors.push({
        field: `${base}.type`,
        message: `Unknown preference type '${
          p.type
        }'. Must be one of: ${VALID_PREFERENCE_TYPES.join(', ')}${hint}`,
      });
    }

    if (!p.title || typeof p.title !== 'string' || !p.title.trim()) {
      errors.push({ field: `${base}.title`, message: 'title is required' });
    }

    if (p.type === 'dropdown') {
      if (!p.data || !Array.isArray(p.data) || p.data.length === 0) {
        errors.push({
          field: `${base}.data`,
          message: 'dropdown requires non-empty data array',
        });
      } else {
        p.data.forEach((d, di) => {
          if (!d.value || !d.title) {
            errors.push({
              field: `${base}.data[${di}]`,
              message: 'each dropdown option needs value and title',
            });
          }
        });
        if (p.default !== undefined) {
          const defaultStr = String(p.default);
          if (!p.data.some((d) => d.value === defaultStr)) {
            errors.push({
              field: `${base}.default`,
              message: `default '${defaultStr}' not in data[]`,
            });
          }
        }
      }
    }

    if (p.type === 'number' && p.default !== undefined && typeof p.default !== 'number') {
      errors.push({ field: `${base}.default`, message: 'number default must be a number' });
    }
    if (p.type === 'checkbox' && p.default !== undefined && typeof p.default !== 'boolean') {
      errors.push({ field: `${base}.default`, message: 'checkbox default must be a boolean' });
    }
    if (p.type === 'aiModel' && p.default !== undefined) {
      const def = p.default as unknown;
      if (
        !def ||
        typeof def !== 'object' ||
        Array.isArray(def) ||
        typeof (def as Record<string, unknown>).providerId !== 'string' ||
        !(def as { providerId: string }).providerId.trim() ||
        typeof (def as Record<string, unknown>).modelId !== 'string' ||
        !(def as { modelId: string }).modelId.trim()
      ) {
        errors.push({
          field: `${base}.default`,
          message: 'aiModel default must be an object with non-empty string providerId and modelId',
        });
      }
    }
  });

  return errors;
}

export function validateFileSearchProviders(
  providers: unknown,
  fieldPrefix: string,
  manifest: AsyarManifest,
): ValidationError[] {
  const errors: ValidationError[] = [];
  if (providers === undefined) return errors;
  if (!Array.isArray(providers) || providers.length === 0) {
    errors.push({ field: fieldPrefix, message: 'must be a non-empty array' });
    return errors;
  }
  if (manifest.type === 'theme') {
    errors.push({
      field: fieldPrefix,
      message: 'Theme extensions must not declare fileSearchProviders',
    });
    return errors;
  }
  if (!manifest.background?.main) {
    errors.push({
      field: 'background.main',
      message:
        'required when manifest declares fileSearchProviders (remote search providers run in the headless worker)',
    });
  }
  const perms = manifest.permissions ?? [];
  if (!perms.includes('network')) {
    errors.push({
      field: 'permissions',
      message: 'manifest with fileSearchProviders requires the "network" permission',
    });
  }
  if (!perms.includes('files:search-provider')) {
    errors.push({
      field: 'permissions',
      message: 'manifest with fileSearchProviders requires the "files:search-provider" permission',
    });
  }
  const seenIds = new Set<string>();
  const idRe = /^[a-z0-9_-]{1,64}$/;
  providers.forEach((item, i) => {
    const itemPrefix = `${fieldPrefix}[${i}]`;
    if (!item || typeof item !== 'object') {
      errors.push({ field: itemPrefix, message: 'must be an object' });
      return;
    }
    const prov = item as Record<string, unknown>;
    if (typeof prov.id !== 'string' || !idRe.test(prov.id)) {
      errors.push({
        field: `${itemPrefix}.id`,
        message: 'must match /^[a-z0-9_-]{1,64}$/',
      });
    } else if (seenIds.has(prov.id)) {
      errors.push({
        field: `${itemPrefix}.id`,
        message: `duplicate file search provider id "${prov.id}"`,
      });
    } else {
      seenIds.add(prov.id);
    }
    if (typeof prov.name !== 'string' || prov.name.trim().length === 0) {
      errors.push({
        field: `${itemPrefix}.name`,
        message: 'must be a non-empty string',
      });
    }
    if (prov.description !== undefined && typeof prov.description !== 'string') {
      errors.push({
        field: `${itemPrefix}.description`,
        message: 'must be a string',
      });
    }
    if (prov.icon !== undefined && typeof prov.icon !== 'string') {
      errors.push({
        field: `${itemPrefix}.icon`,
        message: 'must be a string',
      });
    }
    if (prov.requiresAuth !== undefined && typeof prov.requiresAuth !== 'boolean') {
      errors.push({
        field: `${itemPrefix}.requiresAuth`,
        message: 'must be a boolean',
      });
    }
    if (prov.defaultEnabled !== undefined && typeof prov.defaultEnabled !== 'boolean') {
      errors.push({
        field: `${itemPrefix}.defaultEnabled`,
        message: 'must be a boolean',
      });
    }
  });
  return errors;
}
