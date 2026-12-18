import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { detectCliPackageManager } from './packageManagerProbe';

describe('detectCliPackageManager', () => {
  let tmpDir: string;
  const origEnv = process.env.ASYAR_PM;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asyar-pm-probe-'));
    delete process.env.ASYAR_PM;
  });

  afterEach(() => {
    if (origEnv === undefined) {
      delete process.env.ASYAR_PM;
    } else {
      process.env.ASYAR_PM = origEnv;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('respects ASYAR_PM override', () => {
    process.env.ASYAR_PM = 'bun';
    const res = detectCliPackageManager(tmpDir);
    expect(res?.pm).toBe('bun');
    expect(res?.source).toBe('env');
  });

  it('detects a package manager on the host', () => {
    const res = detectCliPackageManager(tmpDir);
    expect(res).not.toBeNull();
  });
});
