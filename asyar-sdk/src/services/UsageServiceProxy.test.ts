import { describe, it, expect, vi, beforeEach } from 'vitest';
import { UsageServiceProxy } from './UsageServiceProxy';

describe('UsageServiceProxy', () => {
  let proxy: UsageServiceProxy;
  let invokeSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    proxy = new UsageServiceProxy();
    invokeSpy = vi.spyOn(proxy as any, 'invoke').mockResolvedValue(undefined);
  });

  it('invokes usage:getStats', async () => {
    const mockStats = {
      activeDays: 3,
      totalLaunches: 42,
      top: [{ id: 'org.asyar.calculator', label: 'Calculator', count: 12 }],
    };
    invokeSpy.mockResolvedValueOnce(mockStats);

    const result = await proxy.getStats();

    expect(invokeSpy).toHaveBeenCalledWith('usage:getStats');
    expect(result).toEqual(mockStats);
  });

  it('invokes usage:sendNow', async () => {
    invokeSpy.mockResolvedValueOnce(5);

    const result = await proxy.sendNow();

    expect(invokeSpy).toHaveBeenCalledWith('usage:sendNow');
    expect(result).toBe(5);
  });
});
