/**
 * Waits that survive a sleeping Mac. Node's setTimeout does not count time while the machine sleeps, so a long
 * wait is cut into short steps and ends when the wall clock passes the deadline: a wake-up costs at most one step.
 */

/** One sleep step. */
export const WAIT_STEP_MS = 15_000;
/** A step that took this much longer than asked means the host slept. */
export const HOST_SLEPT_OVER_MS = 120_000;

export const realStepSleep = (ms: number): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface WallClockWaitOptions {
  /** One step's sleep (default: setTimeout). */
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  stepMs?: number;
}

export interface HostSleep {
  from: string;
  to: string;
  /** Wall-clock time the step took beyond what was asked. */
  overMs: number;
}

export interface WallClockWait {
  startedAt: string;
  endedAt: string;
  plannedMs: number;
  /** Measured against the wall clock, not the plan. */
  elapsedMs: number;
  hostSleeps: HostSleep[];
}

/** Waits `ms` of wall-clock time in short steps; returns what really elapsed and any gap that looks like a sleeping host. */
export async function waitWallClock(ms: number, options: WallClockWaitOptions = {}): Promise<WallClockWait> {
  const sleep = options.sleep ?? realStepSleep;
  const now = options.now ?? (() => new Date());
  const stepMs = options.stepMs ?? WAIT_STEP_MS;
  const start = now().getTime();
  const deadline = start + ms;
  const hostSleeps: HostSleep[] = [];
  let last = start;
  while (last < deadline) {
    const ask = Math.max(1, Math.min(stepMs, deadline - last));
    await sleep(ask);
    const at = now().getTime();
    if (at - last - ask > HOST_SLEPT_OVER_MS) {
      hostSleeps.push({ from: new Date(last).toISOString(), to: new Date(at).toISOString(), overMs: at - last - ask });
    }
    last = Math.max(at, last + 1); // a clock that stands still cannot hold the loop forever
  }
  return {
    startedAt: new Date(start).toISOString(),
    endedAt: new Date(last).toISOString(),
    plannedMs: ms,
    elapsedMs: Math.max(0, last - start),
    hostSleeps,
  };
}
