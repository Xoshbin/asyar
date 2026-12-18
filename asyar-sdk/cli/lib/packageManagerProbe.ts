import * as fs from 'fs';
import * as path from 'path';
import { execSync } from 'child_process';
import {
  resolvePackageManagerSync,
  type PackageManagerId,
  type ResolvedPackageManager,
} from 'asyar-sdk/packageManager';

export function isCommandAvailable(cmd: string): boolean {
  try {
    execSync(`${cmd} --version`, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

export function getCommandVersion(cmd: string): string | null {
  try {
    return execSync(`${cmd} --version`, { stdio: 'pipe' }).toString().trim();
  } catch {
    return null;
  }
}

export function detectCliPackageManager(
  cwd: string = process.cwd(),
): ResolvedPackageManager | null {
  return resolvePackageManagerSync({
    envOverride: process.env.ASYAR_PM,
    hasLockfile: (filename: string) => fs.existsSync(path.join(cwd, filename)),
    hasCommand: (pm: PackageManagerId) => isCommandAvailable(pm),
  });
}
