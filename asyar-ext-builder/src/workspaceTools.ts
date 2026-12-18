import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { errMessage, isAllowedBashCommand } from './utils';

export interface WorkspaceToolContext {
  baseDir: string;
  capabilitySpecDir: string;
  askUser: (prompt: string, inputKind: 'text' | 'confirm' | 'secret') => Promise<string>;
}

function canonicalizeWithExistingAncestor(target: string): string {
  let current = resolve(target);
  const trailing: string[] = [];
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    trailing.unshift(current.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)));
    current = parent;
  }
  const realBase = existsSync(current) ? realpathSync(current) : current;
  return trailing.length > 0 ? join(realBase, ...trailing) : realBase;
}

/** Resolves a path and ensures its canonical filesystem location stays inside `allowedRoots`. */
export function resolveAllowedPath(
  rawPath: string,
  allowedRoots: string[],
  defaultBase?: string,
): string {
  const trimmed = rawPath.trim();
  if (!trimmed) throw new Error('Path cannot be empty');
  const candidate = isAbsolute(trimmed)
    ? resolve(trimmed)
    : resolve(defaultBase ?? allowedRoots[0], trimmed);
  const canonicalCandidate = canonicalizeWithExistingAncestor(candidate);

  for (const root of allowedRoots) {
    const resolvedRoot = resolve(root);
    const canonicalRoot = existsSync(resolvedRoot) ? realpathSync(resolvedRoot) : resolvedRoot;
    if (
      canonicalCandidate === canonicalRoot ||
      canonicalCandidate.startsWith(canonicalRoot + sep)
    ) {
      return canonicalCandidate;
    }
  }
  throw new Error(`Access denied: path "${rawPath}" is outside allowed directories`);
}

/**
 * Extra workspace-containment check on top of `isAllowedBashCommand`:
 * blocks shell redirections and path arguments (`cd`/`mkdir`/`ls`) that
 * escape `baseDir`.
 */
export function isWorkspaceSafeBashCommand(command: string, baseDir: string): boolean {
  if (/[<>]/.test(command)) return false;
  const segments = command.split(/(?:&&|\|\||;|\||\r|\n)+/);
  for (const seg of segments) {
    const tokens = seg.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const prog = tokens[0];
    if (prog === 'cd' || prog === 'mkdir' || prog === 'ls') {
      for (const arg of tokens.slice(1)) {
        if (arg.startsWith('-')) continue;
        if (arg.includes('..')) return false;
        if (isAbsolute(arg)) {
          try {
            resolveAllowedPath(arg, [baseDir], baseDir);
          } catch {
            return false;
          }
        }
      }
    }
  }
  return true;
}

function walkFiles(dir: string, out: string[] = [], maxFiles = 500): string[] {
  if (out.length >= maxFiles || !existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (out.length >= maxFiles) break;
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out, maxFiles);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function globToRegex(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '\0GLOBSTAR_SLASH\0')
    .replace(/\*\*/g, '\0GLOBSTAR\0')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '.')
    .replace(/\0GLOBSTAR_SLASH\0/g, '(?:.*/)?')
    .replace(/\0GLOBSTAR\0/g, '.*');
  return new RegExp(`^${escaped}$`);
}

function asciiLower(s: string): string {
  return s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
}

/** Strips HTML tags, scripts, and styles into plain text without regex tag filters. */
export function stripHtmlToText(html: string): string {
  const lower = asciiLower(html);
  const out: string[] = [];
  let i = 0;

  while (i < html.length) {
    if (html[i] === '<') {
      const rest = lower.slice(i);
      const blockTag = rest.startsWith('<script')
        ? 'script'
        : rest.startsWith('<style')
          ? 'style'
          : null;

      if (blockTag && /[\s>/]/.test(lower[i + blockTag.length + 1] ?? '>')) {
        const closeMarker = `</${blockTag}`;
        let searchFrom = i + blockTag.length + 1;
        let closeEnd = -1;
        while (searchFrom < lower.length) {
          const closeStart = lower.indexOf(closeMarker, searchFrom);
          if (closeStart === -1) break;
          const afterMarker = lower[closeStart + closeMarker.length] ?? '';
          if (afterMarker === '>' || /\s/.test(afterMarker)) {
            closeEnd = html.indexOf('>', closeStart + closeMarker.length);
            break;
          }
          searchFrom = closeStart + closeMarker.length;
        }
        i = closeEnd === -1 ? html.length : closeEnd + 1;
        out.push(' ');
        continue;
      }

      const tagEnd = html.indexOf('>', i + 1);
      if (tagEnd === -1) break;
      i = tagEnd + 1;
      out.push(' ');
      continue;
    }

    out.push(html[i]);
    i += 1;
  }

  return out.join('').replace(/\s+/g, ' ').trim();
}

/** Executes one of the sandboxed builder tools for the provider-agnostic API loop. */
export async function executeWorkspaceTool(
  name: string,
  rawArgs: Record<string, unknown>,
  ctx: WorkspaceToolContext,
): Promise<string> {
  try {
    switch (name) {
      case 'Read': {
        const filePath = resolveAllowedPath(
          String(rawArgs.file_path ?? rawArgs.path ?? ''),
          [ctx.baseDir, ctx.capabilitySpecDir],
          ctx.baseDir,
        );
        const content = readFileSync(filePath, 'utf8');
        const lines = content.split('\n');
        const offset = Math.max(0, Number(rawArgs.offset ?? 1) - 1);
        const limit = Math.min(800, Math.max(1, Number(rawArgs.limit ?? 400)));
        return lines
          .slice(offset, offset + limit)
          .map((l, idx) => `${offset + idx + 1}\t${l}`)
          .join('\n');
      }

      case 'Write': {
        const filePath = resolveAllowedPath(
          String(rawArgs.file_path ?? rawArgs.path ?? ''),
          [ctx.baseDir],
          ctx.baseDir,
        );
        const content = String(rawArgs.content ?? '');
        mkdirSync(dirname(filePath), { recursive: true });
        writeFileSync(filePath, content, 'utf8');
        return `Wrote ${content.length} bytes to ${filePath}`;
      }

      case 'Edit': {
        const filePath = resolveAllowedPath(
          String(rawArgs.file_path ?? rawArgs.path ?? ''),
          [ctx.baseDir],
          ctx.baseDir,
        );
        const oldStr = String(rawArgs.old_string ?? '');
        const newStr = String(rawArgs.new_string ?? '');
        if (!oldStr) {
          return 'Error: old_string cannot be empty';
        }
        const current = readFileSync(filePath, 'utf8');
        if (!current.includes(oldStr)) {
          return `Error: old_string not found in ${filePath}`;
        }
        const updated = current.replace(oldStr, () => newStr);
        writeFileSync(filePath, updated, 'utf8');
        return `Edited ${filePath}`;
      }

      case 'Glob': {
        const root = rawArgs.path
          ? resolveAllowedPath(
              String(rawArgs.path),
              [ctx.baseDir, ctx.capabilitySpecDir],
              ctx.baseDir,
            )
          : ctx.baseDir;
        const pattern = String(rawArgs.pattern ?? '**/*');
        const regex = globToRegex(pattern);
        const files = walkFiles(root)
          .map((f) => relative(root, f).replace(/\\/g, '/'))
          .filter((rel) => regex.test(rel));
        return files.length > 0 ? files.join('\n') : '(no matches)';
      }

      case 'Grep': {
        const root = rawArgs.path
          ? resolveAllowedPath(
              String(rawArgs.path),
              [ctx.baseDir, ctx.capabilitySpecDir],
              ctx.baseDir,
            )
          : ctx.baseDir;
        const pattern = String(rawArgs.pattern ?? '');
        if (!pattern) return 'Error: pattern is required';
        const re = new RegExp(pattern, 'i');
        const matches: string[] = [];
        const targets = statSync(root).isFile() ? [root] : walkFiles(root);
        for (const file of targets) {
          if (matches.length >= 100) break;
          try {
            const lines = readFileSync(file, 'utf8').split('\n');
            for (let i = 0; i < lines.length; i++) {
              if (re.test(lines[i])) {
                matches.push(`${file}:${i + 1}: ${lines[i]}`);
                if (matches.length >= 100) break;
              }
            }
          } catch {
            // ignore unreadable files
          }
        }
        return matches.length > 0 ? matches.join('\n') : '(no matches)';
      }

      case 'Bash': {
        const command = String(rawArgs.command ?? '');
        if (!isAllowedBashCommand(command)) {
          return 'Blocked by Asyar: only build commands (pnpm/bun/npm/yarn) are permitted.';
        }
        const cwd = rawArgs.cwd
          ? resolveAllowedPath(String(rawArgs.cwd), [ctx.baseDir], ctx.baseDir)
          : ctx.baseDir;
        if (!isWorkspaceSafeBashCommand(command, ctx.baseDir)) {
          return 'Blocked by Asyar: command may not write or navigate outside the workspace.';
        }
        const shell = process.platform === 'win32' ? ['cmd', '/c', command] : ['sh', '-c', command];
        const proc = Bun.spawn(shell, {
          cwd,
          stdout: 'pipe',
          stderr: 'pipe',
        });
        const [stdout, stderr, exitCode] = await Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
          proc.exited,
        ]);
        const combined = [stdout, stderr].filter(Boolean).join('\n').slice(-12000);
        return `exit=${exitCode}\n${combined}`;
      }

      case 'WebFetch': {
        const url = String(rawArgs.url ?? '').trim();
        if (!url.startsWith('https://') && !url.startsWith('http://')) {
          return 'Error: only http/https URLs are allowed';
        }
        const res = await fetch(url, {
          headers: { 'User-Agent': 'Asyar-Extension-Builder/1.0' },
          signal: AbortSignal.timeout(30_000),
        });
        const text = await res.text();
        const cleaned = text.trimStart().startsWith('<') ? stripHtmlToText(text) : text;
        return `HTTP ${res.status}\n${cleaned.slice(0, 32000)}`;
      }

      case 'ask_user': {
        const prompt = String(rawArgs.prompt ?? '');
        const rawKind = String(rawArgs.inputKind ?? 'text');
        const inputKind =
          rawKind === 'confirm' || rawKind === 'secret' || rawKind === 'text' ? rawKind : 'text';
        return await ctx.askUser(prompt, inputKind);
      }

      default:
        return `Error: unknown tool "${name}"`;
    }
  } catch (e) {
    return `Error: ${errMessage(e)}`;
  }
}

/** OpenAI-format tool definitions exposed to provider-agnostic API models. */
export const WORKSPACE_TOOL_DEFINITIONS = [
  {
    name: 'Read',
    description: 'Read a file inside the extension workspace or capability spec directory.',
    parameters: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Path to the file to read.' },
        offset: { type: 'number', description: '1-based start line (optional).' },
        limit: { type: 'number', description: 'Max lines to read (optional).' },
      },
      required: ['file_path'],
    },
  },
  {
    name: 'Write',
    description: 'Create or overwrite a file inside the extension workspace.',
    parameters: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Path to write inside baseDir.' },
        content: { type: 'string', description: 'Full file contents.' },
      },
      required: ['file_path', 'content'],
    },
  },
  {
    name: 'Edit',
    description: 'Replace an exact string in an existing workspace file.',
    parameters: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Path to the file to edit.' },
        old_string: { type: 'string', description: 'Exact text to replace.' },
        new_string: { type: 'string', description: 'Replacement text.' },
      },
      required: ['file_path', 'old_string', 'new_string'],
    },
  },
  {
    name: 'Glob',
    description: 'Find files matching a glob pattern.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Glob pattern such as "**/*.ts".' },
        path: { type: 'string', description: 'Optional directory root.' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'Grep',
    description: 'Search for a regex pattern across files.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Regex pattern to search for.' },
        path: { type: 'string', description: 'Optional file or directory root.' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'Bash',
    description:
      'Run an allowlisted build command (install --ignore-scripts, run build via pnpm/bun/npm/yarn) inside the workspace.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command to execute.' },
        cwd: { type: 'string', description: 'Working directory inside baseDir (optional).' },
      },
      required: ['command'],
    },
  },
  {
    name: 'WebFetch',
    description: 'Fetch live documentation or API reference from an HTTPS URL.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'URL to fetch.' },
      },
      required: ['url'],
    },
  },
  {
    name: 'ask_user',
    description:
      'Ask the human operator a question and wait for their answer (choices, confirmations, or API keys).',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Question to display.' },
        inputKind: {
          type: 'string',
          enum: ['text', 'confirm', 'secret'],
          description: '"secret" for API keys, "confirm" for yes/no, "text" otherwise.',
        },
      },
      required: ['prompt', 'inputKind'],
    },
  },
] as const;
