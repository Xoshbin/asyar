import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockConfirmAlert = vi.hoisted(() => vi.fn());
const mockOpenTerminal = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const mockResolvePm = vi.hoisted(() => vi.fn());

vi.mock('../../../services/feedback/feedbackService.svelte', () => ({
  feedbackService: { confirmAlert: mockConfirmAlert },
}));
vi.mock('./openTerminal', () => ({ openTerminalAt: mockOpenTerminal }));
vi.mock('../packageManagerResolver', () => ({
  resolveLauncherPackageManager: mockResolvePm,
}));

import { publishExtension, resolvePublishCommand, PUBLISH_COMMAND } from './publishExtension';

beforeEach(() => {
  mockConfirmAlert.mockReset();
  mockOpenTerminal.mockClear();
  mockResolvePm.mockReset().mockResolvedValue(null);
});

describe('publishExtension', () => {
  it('opens a terminal with the resolved publish command when confirmed', async () => {
    mockConfirmAlert.mockResolvedValue(true);
    mockResolvePm.mockResolvedValue({ pm: 'bun', source: 'path', executable: 'bun' });
    await publishExtension('/home/u/AsyarExtensions/com.x.notion');
    expect(mockOpenTerminal).toHaveBeenCalledWith(
      '/home/u/AsyarExtensions/com.x.notion',
      'bun x asyar publish',
    );
  });

  it('does nothing when the user cancels the confirm', async () => {
    mockConfirmAlert.mockResolvedValue(false);
    await publishExtension('/home/u/AsyarExtensions/com.x.notion');
    expect(mockOpenTerminal).not.toHaveBeenCalled();
  });

  it('falls back to pnpm exec asyar publish when no package manager is resolved', async () => {
    mockResolvePm.mockResolvedValue(null);
    expect(await resolvePublishCommand('/home/u/AsyarExtensions/com.x.notion')).toBe(
      PUBLISH_COMMAND,
    );
    expect(PUBLISH_COMMAND).toBe('pnpm exec asyar publish');
  });
});
