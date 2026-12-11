/**
 * When to calculate (R26, R35, R36): on start, once per local day (with the thermostat record and
 * the day's projection), and shortly after any change to bills, price changes, the override or
 * the settings.
 */
import type { IsoDate, LogFn } from './core/types.js';

/** Delay after a change before recalculating; well inside the 1 minute of R26. */
export const RECALC_DELAY_MS = 5_000;
/** Longest wait after the first change of a burst, so a stream of changes cannot postpone it. */
export const MAX_RECALC_WAIT_MS = 30_000;
/** Wait before a failed run is tried again. */
export const RETRY_DELAY_MS = 60_000;
/** How often the scheduler checks for a new day. */
export const TICK_MS = 15 * 60_000;
/** A run older than this triggers the daily run, so a result is never older than 24 h. */
export const MAX_RESULT_AGE_MS = 23 * 3_600_000;

export interface SchedulerOptions {
  /** The daily run: thermostat record, weather, estimate, projection. */
  daily: () => Promise<void>;
  /** A recalculation after a change. */
  recalculate: () => Promise<void>;
  now: () => number;
  /** Local date of an instant in the HA time zone. */
  localDate: (ms: number) => IsoDate;
  log: LogFn;
}

type Job = 'daily' | 'recalculate';

export class Scheduler {
  private tickTimer: NodeJS.Timeout | null = null;
  private recalcTimer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private retryJob: Job | null = null;
  /** When the first change of the current burst arrived; null with no recalculation waiting. */
  private burstStartedAt: number | null = null;
  private running: Promise<void> | null = null;
  private queued: Job | null = null;
  private lastDailyDate: IsoDate | null = null;
  private lastRunAt = -Infinity;

  constructor(private readonly options: SchedulerOptions) {}

  start(): Promise<void> {
    this.tickTimer = setInterval(() => this.tick(), TICK_MS);
    return this.run('daily');
  }

  stop(): void {
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.recalcTimer) clearTimeout(this.recalcTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.tickTimer = null;
    this.recalcTimer = null;
    this.retryTimer = null;
    this.retryJob = null;
    this.burstStartedAt = null;
  }

  /**
   * Recalculates once, RECALC_DELAY_MS after the last of a burst of changes, but no later than
   * MAX_RECALC_WAIT_MS after the first one.
   */
  requestRecalculation(): void {
    const now = this.options.now();
    this.burstStartedAt ??= now;
    const delay = Math.min(RECALC_DELAY_MS, this.burstStartedAt + MAX_RECALC_WAIT_MS - now);
    if (this.recalcTimer) clearTimeout(this.recalcTimer);
    this.recalcTimer = setTimeout(
      () => {
        this.recalcTimer = null;
        this.burstStartedAt = null;
        void this.run('recalculate');
      },
      Math.max(0, delay),
    );
  }

  /** Tries a failed job again after RETRY_DELAY_MS (R26), instead of waiting for the next day. */
  private scheduleRetry(job: Job): void {
    if (this.tickTimer === null) return; // stopped
    if (this.retryTimer) clearTimeout(this.retryTimer);
    // A daily run waiting for its retry is not replaced by a recalculation.
    this.retryJob = this.retryJob === 'daily' ? 'daily' : job;
    this.retryTimer = setTimeout(() => {
      const next = this.retryJob ?? job;
      this.retryTimer = null;
      this.retryJob = null;
      void this.run(next);
    }, RETRY_DELAY_MS);
  }

  private tick(): void {
    const now = this.options.now();
    const newDay = this.options.localDate(now) !== this.lastDailyDate;
    if (newDay || now - this.lastRunAt >= MAX_RESULT_AGE_MS) void this.run('daily');
  }

  /** Runs a job; a job asked for while another runs waits for it (a daily one wins). */
  private run(job: Job): Promise<void> {
    if (this.running) {
      if (this.queued !== 'daily') this.queued = job;
      return this.running;
    }
    this.running = this.execute(job).finally(() => {
      this.running = null;
      const next = this.queued;
      this.queued = null;
      if (next) void this.run(next);
    });
    return this.running;
  }

  private async execute(job: Job): Promise<void> {
    const startedAt = this.options.now();
    try {
      if (job === 'daily') {
        await this.options.daily();
        this.lastDailyDate = this.options.localDate(startedAt);
      } else {
        await this.options.recalculate();
      }
    } catch (error) {
      this.options.log(`Calculation failed: ${String(error)}`);
      this.scheduleRetry(job);
    } finally {
      this.lastRunAt = startedAt;
    }
  }
}
