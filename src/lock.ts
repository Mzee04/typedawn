import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** True when a process with this pid exists (a permission error still means it exists). */
export function pidIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export interface LockOptions {
  pid?: number;
  isAlive?: (pid: number) => boolean;
  /** A lock folder with no pid file this old is a crash between `mkdir` and the write. */
  graceMs?: number;
}

export interface HeldLock {
  /** The previous holder was dead and the lock was taken over from it. */
  takenOver: boolean;
  release(): void;
}

function holderOf(dir: string): number | null {
  try {
    const pid = Number(readFileSync(join(dir, "pid"), "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/**
 * A lock directory holding the owner's pid (macOS has no `flock`). `mkdir` is the atomic step. A lock whose
 * holder is dead is taken over; one whose holder lives, or is still being written, is left alone (null).
 */
export function acquireLock(dir: string, options: LockOptions = {}): HeldLock | null {
  const pid = options.pid ?? process.pid;
  const isAlive = options.isAlive ?? pidIsAlive;
  mkdirSync(dirname(dir), { recursive: true });
  let takenOver = false;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      mkdirSync(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
      const holder = holderOf(dir);
      const young = holder === null && Date.now() - statSync(dir).mtimeMs < (options.graceMs ?? 10_000);
      if (young || (holder !== null && isAlive(holder))) {
        return null;
      }
      rmSync(dir, { recursive: true, force: true });
      takenOver = true;
      continue;
    }
    writeFileSync(join(dir, "pid"), `${pid}\n`);
    return {
      takenOver,
      release: () => {
        if (holderOf(dir) === pid) {
          rmSync(dir, { recursive: true, force: true });
        }
      },
    };
  }
  return null;
}
