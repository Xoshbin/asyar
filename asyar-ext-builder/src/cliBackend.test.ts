import { describe, expect, it } from 'bun:test';
import {
  buildAgyExecArgs,
  buildCodexExecArgs,
  parseAgyJsonLine,
  parseCodexJsonLine,
} from './cliBackend';

describe('buildCodexExecArgs', () => {
  it('builds read-only args for feasibility gate', () => {
    const args = buildCodexExecArgs('check this', '/tmp/ext', 'gpt-5-codex', true);
    expect(args).toContain('exec');
    expect(args).toContain('--json');
    expect(args).toContain('--sandbox');
    expect(args).toContain('read-only');
    expect(args).toContain('--model');
    expect(args).toContain('gpt-5-codex');
  });

  it('builds full-auto args for extension build', () => {
    const args = buildCodexExecArgs('build it', '/tmp/ext', undefined, false);
    expect(args).toContain('--full-auto');
    expect(args).toContain('-C');
    expect(args).toContain('/tmp/ext');
    expect(args).not.toContain('--model');
  });
});

describe('buildAgyExecArgs', () => {
  it('skips obsolete gemini-1/2 models and keeps valid models', () => {
    expect(buildAgyExecArgs('hi', 'gemini-2.5-flash')).not.toContain('--model');
    expect(buildAgyExecArgs('hi', 'gemini-3-pro')).toContain('--model');
  });
});

describe('CLI JSONL line parsers', () => {
  it('extracts codex agent_message text and command step', () => {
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
  });

  it('extracts agy assistant text and real stream-json step_update/result events', () => {
    const line = JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'EXTENSION_ID=com.test.agy' }] },
    });
    expect(parseAgyJsonLine(line).text).toBe('EXTENSION_ID=com.test.agy');

    const stepLine = JSON.stringify({
      event: 'step_update',
      step_update: { step_type: 'agent_response', text_delta: '{"possible":true}' },
    });
    expect(parseAgyJsonLine(stepLine).text).toBe('{"possible":true}');

    const resultLine = JSON.stringify({
      event: 'result',
      result: { status: 'SUCCESS', response: 'EXTENSION_ID=com.test.realagy' },
    });
    expect(parseAgyJsonLine(resultLine).text).toBe('EXTENSION_ID=com.test.realagy');
  });
});
