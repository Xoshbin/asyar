import { describe, expect, it } from 'bun:test';
import {
  buildAgyExecArgs,
  buildCodexExecArgs,
  parseAgyJsonLine,
  parseCodexJsonLine,
} from './cliBackend';

describe('buildCodexExecArgs', () => {
  it('builds read-only args for feasibility gate and disables user MCP servers', () => {
    const args = buildCodexExecArgs('check this', '/tmp/ext', 'gpt-5-codex', true);
    expect(args).toContain('exec');
    expect(args).toContain('--json');
    expect(args).toContain('--sandbox');
    expect(args).toContain('read-only');
    expect(args).toContain('-c');
    expect(args).toContain('mcp_servers={}');
    expect(args).toContain('--model');
    expect(args).toContain('gpt-5-codex');
    expect(args).not.toContain('--dangerously-bypass-approvals-and-sandbox');
  });

  it('builds full-auto args for extension build and disables user MCP servers', () => {
    const args = buildCodexExecArgs('build it', '/tmp/ext', undefined, false);
    expect(args).toContain('--full-auto');
    expect(args).toContain('-c');
    expect(args).toContain('mcp_servers={}');
    expect(args).toContain('-C');
    expect(args).toContain('/tmp/ext');
    expect(args).not.toContain('--model');
    expect(args).not.toContain('--dangerously-bypass-approvals-and-sandbox');
  });
});

describe('buildAgyExecArgs', () => {
  const parseSettingsArg = (args: string[]): Record<string, any> => {
    const idx = args.indexOf('--settings');
    expect(idx).toBeGreaterThan(-1);
    return JSON.parse(args[idx + 1]);
  };

  it('skips obsolete gemini-1/2 models and keeps valid models', () => {
    expect(buildAgyExecArgs('hi', 'gemini-2.5-flash')).not.toContain('--model');
    expect(buildAgyExecArgs('hi', 'gemini-3-pro')).toContain('--model');
  });

  it('always enables --sandbox, never skips permissions, and configures scoped --settings for readOnly vs builds', () => {
    const ro = buildAgyExecArgs('check', undefined, true);
    expect(ro).toContain('--sandbox');
    expect(ro).not.toContain('--mode');
    expect(ro).not.toContain('--dangerously-skip-permissions');
    const roSettings = parseSettingsArg(ro);
    expect(roSettings.enableTerminalSandbox).toBe(true);
    expect(roSettings.toolPermission).toBe('request-review');
    expect(roSettings.permissions.deny).toContain('mcp(*)');
    expect(roSettings.permissions.deny).toContain('command(*)');
    expect(roSettings.permissions.deny).toContain('write_file(*)');

    const rw = buildAgyExecArgs('build', undefined, false, ['/res/capabilitySpec']);
    expect(rw).toContain('--sandbox');
    expect(rw).not.toContain('--dangerously-skip-permissions');
    const modeIdx = rw.indexOf('--mode');
    expect(modeIdx).toBeGreaterThan(-1);
    expect(rw[modeIdx + 1]).toBe('accept-edits');
    expect(rw).toContain('--add-dir');
    expect(rw).toContain('/res/capabilitySpec');

    const rwSettings = parseSettingsArg(rw);
    expect(rwSettings.enableTerminalSandbox).toBe(true);
    expect(rwSettings.toolPermission).toBe('proceed-in-sandbox');
    expect(rwSettings.permissions.allow).toContain('read_url(registry.npmjs.org)');
    expect(rwSettings.permissions.allow).toContain('read_url(raw.githubusercontent.com)');
    // Never grant command(...) allow rules that would also permit unsandboxed execution.
    expect(rwSettings.permissions.allow.some((rule: string) => rule.startsWith('command('))).toBe(
      false,
    );
    expect(rwSettings.permissions.deny).toContain('mcp(*)');
  });
});

describe('CLI JSONL line parsers', () => {
  it('extracts codex agent_message text, command step, and error events', () => {
    const cmdLine = JSON.stringify({
      type: 'item.completed',
      item: { type: 'command_execution', command: 'pnpm run build' },
    });
    expect(parseCodexJsonLine(cmdLine).step).toBe('Running pnpm run build');

    const msgLine = JSON.stringify({
      type: 'item.completed',
      item: { type: 'agent_message', text: 'EXTENSION_ID=com.test.codex' },
    });
    expect(parseCodexJsonLine(msgLine).text).toBe('EXTENSION_ID=com.test.codex');

    const errLine = JSON.stringify({
      type: 'turn.failed',
      error: { message: 'model_not_found' },
    });
    expect(parseCodexJsonLine(errLine)).toEqual({ error: 'model_not_found', fatal: true });

    const warnLine = JSON.stringify({
      type: 'error',
      message: 'transient warning',
    });
    expect(parseCodexJsonLine(warnLine)).toEqual({ error: 'transient warning' });
  });

  it('extracts agy assistant text, deltas, tool_name steps, and result/error events', () => {
    const line = JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'EXTENSION_ID=com.test.agy' }] },
    });
    expect(parseAgyJsonLine(line).text).toBe('EXTENSION_ID=com.test.agy');

    const stepLine = JSON.stringify({
      event: 'step_update',
      step_update: { step_type: 'agent_response', text_delta: '{"possible":true}' },
    });
    expect(parseAgyJsonLine(stepLine).delta).toBe('{"possible":true}');

    const toolLine = JSON.stringify({
      event: 'step_update',
      step_update: { step_type: 'tool', tool_name: 'write_file', state: 'ACTIVE' },
    });
    expect(parseAgyJsonLine(toolLine).step).toBe('Using write_file');

    const resultLine = JSON.stringify({
      event: 'result',
      result: { status: 'SUCCESS', response: 'EXTENSION_ID=com.test.realagy' },
    });
    expect(parseAgyJsonLine(resultLine).text).toBe('EXTENSION_ID=com.test.realagy');

    const errorResult = JSON.stringify({
      event: 'result',
      result: { status: 'ERROR', error: 'auth expired' },
    });
    expect(parseAgyJsonLine(errorResult)).toEqual({ error: 'auth expired', fatal: true });
  });
});
