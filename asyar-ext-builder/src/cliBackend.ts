import type { BuilderProviderConfig } from './providerConfig';

export interface ParsedCliLine {
  step?: string;
  delta?: string;
  text?: string;
  error?: string;
  fatal?: boolean;
}

/** Builds CLI arguments for `codex exec` in read-only or full-auto workspace mode. */
export function buildCodexExecArgs(
  prompt: string,
  baseDir: string,
  model: string | undefined,
  readOnly: boolean,
): string[] {
  const args = [
    'exec',
    '--json',
    '--skip-git-repo-check',
    '-c',
    'mcp_servers={}',
    ...(readOnly ? ['--sandbox', 'read-only'] : ['--full-auto']),
    '-C',
    baseDir,
  ];
  if (model && model.trim().length > 0) {
    args.push('--model', model.trim());
  }
  args.push(prompt);
  return args;
}

/**
 * Session-only `agy --settings` policy for read-only feasibility checks:
 * keeps the terminal sandbox on and denies all MCP tools, shell commands, and writes.
 */
const AGY_READ_ONLY_SETTINGS = JSON.stringify({
  enableTerminalSandbox: true,
  toolPermission: 'request-review',
  permissions: {
    deny: ['mcp(*)', 'command(*)', 'write_file(*)'],
  },
});

/**
 * Session-only `agy --settings` policy for unattended extension builds:
 * - `proceed-in-sandbox` auto-approves commands ONLY while they stay inside the OS
 *   sandbox (deliberately avoiding `command(...)` allow rules, which would also permit
 *   unsandboxed host execution via `BypassSandbox`).
 * - `read_url(...)` scopes sandbox outbound network access to npm packages and Asyar's
 *   authoring examples/docs; all other domains remain blocked.
 * - `deny: ["mcp(*)"]` blocks the user's personal MCP servers from the builder run.
 */
const AGY_BUILD_SETTINGS = JSON.stringify({
  enableTerminalSandbox: true,
  toolPermission: 'proceed-in-sandbox',
  permissions: {
    allow: ['read_url(registry.npmjs.org)', 'read_url(raw.githubusercontent.com)'],
    deny: ['mcp(*)'],
  },
});

/**
 * Builds CLI arguments for non-interactive `agy` runs.
 * Always enables `--sandbox`, passes a session-only `--settings` policy, and never
 * passes `--dangerously-skip-permissions`.
 * - `readOnly = true` (feasibility gate): sandboxed read-only run with commands, writes,
 *   and personal MCP servers denied.
 * - `readOnly = false` (extension build): pairs `--sandbox` + `--mode accept-edits` with
 *   `proceed-in-sandbox` and scoped registry/docs `read_url` grants, attaching `extraDirs`
 *   via `--add-dir` (e.g. capabilitySpecDir).
 */
export function buildAgyExecArgs(
  prompt: string,
  model: string | undefined,
  readOnly = true,
  extraDirs: string[] = [],
): string[] {
  const args = [
    '-p',
    prompt,
    '--output-format',
    'stream-json',
    '--disable-slash-commands',
    '--sandbox',
    '--settings',
    readOnly ? AGY_READ_ONLY_SETTINGS : AGY_BUILD_SETTINGS,
  ];
  if (!readOnly) {
    args.push('--mode', 'accept-edits');
  }
  for (const dir of extraDirs) {
    if (dir.trim().length > 0) {
      args.push('--add-dir', dir);
    }
  }
  const trimmed = model?.trim() ?? '';
  if (trimmed.length > 0 && !trimmed.startsWith('gemini-1.') && !trimmed.startsWith('gemini-2.')) {
    args.push('--model', trimmed);
  }
  return args;
}

/** Extracts progress steps, errors, and assistant text from a `codex exec --json` JSONL line. */
export function parseCodexJsonLine(line: string): ParsedCliLine {
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return {};
  }
  if (obj.type === 'error' && typeof obj.message === 'string' && obj.message.length > 0) {
    return { error: obj.message };
  }
  if (obj.type === 'turn.failed' && typeof obj.error === 'object' && obj.error !== null) {
    const err = obj.error as { message?: string };
    if (typeof err.message === 'string' && err.message.length > 0) {
      return { error: err.message, fatal: true };
    }
  }
  if (obj.type === 'item.completed' && typeof obj.item === 'object' && obj.item !== null) {
    const item = obj.item as Record<string, unknown>;
    if (item.type === 'agent_message' && typeof item.text === 'string') {
      return { text: item.text };
    }
    if (item.type === 'command_execution' && typeof item.command === 'string') {
      return { step: `Running ${item.command.slice(0, 60)}` };
    }
    if (item.type === 'file_change') {
      return { step: 'Updating extension files' };
    }
  }
  if (obj.type === 'message' && typeof obj.content === 'string') {
    return { text: obj.content };
  }
  return {};
}

/** Extracts progress steps, errors, and assistant text from an `agy --output-format stream-json` line. */
export function parseAgyJsonLine(line: string): ParsedCliLine {
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return {};
  }
  if (
    obj.event === 'step_update' &&
    typeof obj.step_update === 'object' &&
    obj.step_update !== null
  ) {
    const su = obj.step_update as {
      step_type?: string;
      text_delta?: string;
      tool_name?: string;
      state?: string;
    };
    const delta =
      typeof su.text_delta === 'string' && su.text_delta.length > 0 ? su.text_delta : undefined;
    let step: string | undefined;
    if (su.step_type === 'tool' && typeof su.tool_name === 'string' && su.state !== 'DONE') {
      step = `Using ${su.tool_name}`;
    } else if (
      typeof su.step_type === 'string' &&
      su.step_type !== 'user_input' &&
      su.step_type !== 'agent_response' &&
      su.step_type !== 'tool' &&
      su.state !== 'DONE'
    ) {
      step = `Running ${su.step_type}`;
    }
    return {
      ...(delta ? { delta } : {}),
      ...(step ? { step } : {}),
    };
  }
  if (obj.event === 'result' && typeof obj.result === 'object' && obj.result !== null) {
    const res = obj.result as { status?: string; response?: string; error?: string };
    if (res.status === 'ERROR' || (typeof res.error === 'string' && res.error.length > 0)) {
      return { error: res.error || res.response || 'Antigravity CLI failed', fatal: true };
    }
    if (typeof res.response === 'string' && res.response.length > 0) {
      return { text: res.response };
    }
  }
  if (obj.type === 'assistant' && typeof obj.message === 'object' && obj.message !== null) {
    const msg = obj.message as { content?: Array<{ type?: string; text?: string; name?: string }> };
    if (Array.isArray(msg.content)) {
      const texts: string[] = [];
      let step: string | undefined;
      for (const block of msg.content) {
        if (block.type === 'text' && typeof block.text === 'string') {
          texts.push(block.text);
        } else if (block.type === 'tool_use' && typeof block.name === 'string') {
          step = `Using ${block.name}`;
        }
      }
      return {
        ...(texts.length > 0 ? { text: texts.join('') } : {}),
        ...(step ? { step } : {}),
      };
    }
  }
  if (obj.type === 'result' && typeof obj.result === 'string' && obj.result.length > 0) {
    return { text: obj.result };
  }
  return {};
}

async function runCliProcess(
  binPath: string,
  args: string[],
  cwd: string,
  parseLine: (line: string) => ParsedCliLine,
  onStep?: (step: string) => void,
  abortSignal?: AbortSignal,
): Promise<{ finalText: string; log: string }> {
  const proc = Bun.spawn([binPath, ...args], {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
  });

  if (abortSignal) {
    const onAbort = () => {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    };
    if (abortSignal.aborted) {
      onAbort();
    } else {
      abortSignal.addEventListener('abort', onAbort, { once: true });
    }
  }

  // Drain stderr concurrently so a chatty CLI can never block on a full pipe buffer.
  const stderrPromise = new Response(proc.stderr).text();

  let log = '';
  let finalText = '';
  let accumulatedDeltas = '';
  let streamError = '';
  let terminalError = '';
  const decoder = new TextDecoder();
  let buffer = '';

  const processLine = (rawLine: string) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    const parsed = parseLine(trimmed);
    if (parsed.step && onStep) onStep(parsed.step);
    if (parsed.error) {
      streamError = parsed.error;
      if (parsed.fatal) terminalError = parsed.error;
      log = `${log}\n${parsed.error}`.slice(-4000);
    }
    if (parsed.delta) {
      accumulatedDeltas += parsed.delta;
      log = `${log}${parsed.delta}`.slice(-4000);
    }
    if (parsed.text) {
      finalText = parsed.text;
      log = `${log}\n${parsed.text}`.slice(-4000);
    }
  };

  const reader = proc.stdout.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n');
    buffer = parts.pop() ?? '';
    for (const part of parts) {
      processLine(part);
    }
  }
  if (buffer.trim()) {
    processLine(buffer);
  }

  const [stderrText, exitCode] = await Promise.all([stderrPromise, proc.exited]);
  if (exitCode !== 0) {
    throw new Error(
      stderrText.trim() ||
        terminalError ||
        streamError ||
        `CLI process exited with code ${exitCode}`,
    );
  }
  if (terminalError) {
    throw new Error(terminalError);
  }
  if (streamError && !finalText && !accumulatedDeltas) {
    throw new Error(streamError);
  }
  return { finalText: finalText || accumulatedDeltas, log };
}

/** Single-shot text completion via `codex` or `agy` CLI. */
export async function cliCompleteText(
  cfg: BuilderProviderConfig,
  prompt: string,
  cwd: string,
): Promise<string> {
  if (!cfg.cliPath) throw new Error(`Missing CLI binary path for ${cfg.engine}`);
  if (cfg.engine === 'openai') {
    const args = buildCodexExecArgs(prompt, cwd, cfg.model, true);
    const { finalText } = await runCliProcess(cfg.cliPath, args, cwd, parseCodexJsonLine);
    return finalText;
  }
  const args = buildAgyExecArgs(prompt, cfg.model, true);
  const { finalText } = await runCliProcess(cfg.cliPath, args, cwd, parseAgyJsonLine);
  return finalText;
}

/** Runs an extension build via `codex` or `agy` CLI in `baseDir`. */
export async function runCliAgent(
  cfg: BuilderProviderConfig,
  opts: {
    prompt: string;
    baseDir: string;
    capabilitySpecDir?: string;
    onStep: (step: string) => void;
    abortSignal?: AbortSignal;
  },
): Promise<{ finalText: string; log: string }> {
  if (!cfg.cliPath) throw new Error(`Missing CLI binary path for ${cfg.engine}`);
  if (cfg.engine === 'openai') {
    const args = buildCodexExecArgs(opts.prompt, opts.baseDir, cfg.model, false);
    return runCliProcess(
      cfg.cliPath,
      args,
      opts.baseDir,
      parseCodexJsonLine,
      opts.onStep,
      opts.abortSignal,
    );
  }
  const extraDirs = opts.capabilitySpecDir ? [opts.capabilitySpecDir] : [];
  const args = buildAgyExecArgs(opts.prompt, cfg.model, false, extraDirs);
  return runCliProcess(
    cfg.cliPath,
    args,
    opts.baseDir,
    parseAgyJsonLine,
    opts.onStep,
    opts.abortSignal,
  );
}
