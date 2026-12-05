import type { BuilderProviderConfig } from './providerConfig';

export interface ParsedCliLine {
  step?: string;
  text?: string;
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

/** Builds CLI arguments for non-interactive `agy` runs. */
export function buildAgyExecArgs(prompt: string, model: string | undefined): string[] {
  const args = [
    '-p',
    prompt,
    '--output-format',
    'stream-json',
    '--disable-slash-commands',
    '--sandbox',
  ];
  const trimmed = model?.trim() ?? '';
  if (trimmed.length > 0 && !trimmed.startsWith('gemini-1.') && !trimmed.startsWith('gemini-2.')) {
    args.push('--model', trimmed);
  }
  return args;
}

/** Extracts progress steps and assistant text from a `codex exec --json` JSONL line. */
export function parseCodexJsonLine(line: string): ParsedCliLine {
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return {};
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

/** Extracts progress steps and assistant text from an `agy --output-format stream-json` line. */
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
    const su = obj.step_update as { step_type?: string; text_delta?: string };
    const text =
      typeof su.text_delta === 'string' && su.text_delta.length > 0 ? su.text_delta : undefined;
    const step =
      typeof su.step_type === 'string' &&
      su.step_type !== 'user_input' &&
      su.step_type !== 'agent_response'
        ? `Running ${su.step_type}`
        : undefined;
    return {
      ...(text ? { text } : {}),
      ...(step ? { step } : {}),
    };
  }
  if (obj.event === 'result' && typeof obj.result === 'object' && obj.result !== null) {
    const res = obj.result as { response?: string };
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

  let log = '';
  let finalText = '';
  const decoder = new TextDecoder();
  let buffer = '';

  const reader = proc.stdout.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n');
    buffer = parts.pop() ?? '';
    for (const part of parts) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const parsed = parseLine(trimmed);
      if (parsed.step && onStep) onStep(parsed.step);
      if (parsed.text) {
        finalText = parsed.text;
        log = `${log}\n${parsed.text}`.slice(-4000);
      }
    }
  }
  if (buffer.trim()) {
    const parsed = parseLine(buffer.trim());
    if (parsed.text) {
      finalText = parsed.text;
      log = `${log}\n${parsed.text}`.slice(-4000);
    }
  }

  const stderrText = await new Response(proc.stderr).text();
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    throw new Error(stderrText.trim() || `CLI process exited with code ${exitCode}`);
  }
  return { finalText, log };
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
  const args = buildAgyExecArgs(prompt, cfg.model);
  const { finalText } = await runCliProcess(cfg.cliPath, args, cwd, parseAgyJsonLine);
  return finalText;
}

/** Runs an extension build via `codex` or `agy` CLI in `baseDir`. */
export async function runCliAgent(
  cfg: BuilderProviderConfig,
  opts: {
    prompt: string;
    baseDir: string;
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
  const args = buildAgyExecArgs(opts.prompt, cfg.model);
  return runCliProcess(
    cfg.cliPath,
    args,
    opts.baseDir,
    parseAgyJsonLine,
    opts.onStep,
    opts.abortSignal,
  );
}
