import { describe, it, expect } from 'bun:test';
import { buildGatePrompt, parseVerdict } from './feasibilityGate';

describe('buildGatePrompt', () => {
  it('embeds the user request and the capability list', () => {
    const p = buildGatePrompt('build a keylogger', {
      permissions: ['network'],
      cannot: ['No native/OS access'],
    } as any);
    expect(p).toContain('build a keylogger');
    expect(p).toContain('network');
    expect(p).toContain('No native/OS access');
  });
});

describe('parseVerdict', () => {
  it('parses a possible verdict', () => {
    expect(parseVerdict('{"possible":true,"reason":"fits storage + network"}')).toEqual({
      possible: true,
      reason: 'fits storage + network',
    });
  });
  it('parses an impossible verdict with reason', () => {
    expect(
      parseVerdict('garbage {"possible":false,"reason":"needs a keylogger"} trailing'),
    ).toEqual({ possible: false, reason: 'needs a keylogger' });
  });
  it('parses fenced JSON and reasons containing braces', () => {
    const raw = '```json\n{"possible":true,"reason":"Use {storage:read} permission"}\n```';
    expect(parseVerdict(raw)).toEqual({
      possible: true,
      reason: 'Use {storage:read} permission',
    });
  });
  it('rejects non-boolean possible values like string "false"', () => {
    const v = parseVerdict('{"possible":"false","reason":"Cannot access {native} APIs"}');
    expect(v.possible).toBe(false);
  });
  it('defaults to impossible when unparseable (fail safe) and surfaces snippet', () => {
    const v = parseVerdict('no json here');
    expect(v.possible).toBe(false);
    expect(v.reason).toContain('no json here');
  });
});
