import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localDate } from '../src/core/dates.js';
import {
  MAX_RECALC_WAIT_MS,
  MAX_RESULT_AGE_MS,
  RECALC_DELAY_MS,
  RETRY_DELAY_MS,
  Scheduler,
} from '../src/scheduler.js';

const TZ = 'Europe/Bucharest';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** The scheduler's own check runs every 15 minutes; a retry must come sooner. */
const TICK_GUARD = 15 * MINUTE;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-08T08:20:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

function scheduler(
  overrides: { daily?: () => Promise<void>; recalculate?: () => Promise<void> } = {},
) {
  const runs: { kind: string; at: number }[] = [];
  const log = vi.fn();
  const instance = new Scheduler({
    daily: overrides.daily ?? (async () => void runs.push({ kind: 'daily', at: Date.now() })),
    recalculate:
      overrides.recalculate ??
      (async () => void runs.push({ kind: 'recalculate', at: Date.now() })),
    now: () => Date.now(),
    localDate: (ms) => localDate(ms, TZ),
    log,
  });
  return { instance, runs, log };
}

describe('scheduler (R26)', () => {
  it('calculates on start', async () => {
    const { instance, runs } = scheduler();
    await instance.start();
    expect(runs).toEqual([{ kind: 'daily', at: Date.now() }]);
    instance.stop();
  });

  it('AC34: recalculates within 1 minute after a change, once per burst', async () => {
    const { instance, runs } = scheduler();
    await instance.start();
    const changedAt = Date.now();
    instance.requestRecalculation();
    await vi.advanceTimersByTimeAsync(1000);
    instance.requestRecalculation();
    await vi.advanceTimersByTimeAsync(MINUTE);
    const recalcs = runs.filter((run) => run.kind === 'recalculate');
    expect(recalcs).toHaveLength(1);
    expect(recalcs[0]!.at - changedAt).toBeLessThanOrEqual(MINUTE);
    expect(RECALC_DELAY_MS).toBeLessThan(MINUTE);
    instance.stop();
  });

  it('AC34: with no changes, the last calculation is never older than 24 h, and each day runs', async () => {
    const { instance, runs } = scheduler();
    await instance.start();
    const end = Date.now() + 4 * DAY;
    let worstAge = 0;
    while (Date.now() < end) {
      await vi.advanceTimersByTimeAsync(5 * MINUTE);
      const last = runs.at(-1)!.at;
      worstAge = Math.max(worstAge, Date.now() - last);
    }
    expect(worstAge).toBeLessThanOrEqual(DAY);
    expect(worstAge).toBeLessThanOrEqual(MAX_RESULT_AGE_MS + 15 * MINUTE);
    const days = new Set(runs.map((run) => localDate(run.at, TZ)));
    expect(days.size).toBe(5);
    instance.stop();
  });

  it('logs a failed run and tries it again after the backoff, not the next day', async () => {
    let calls = 0;
    const { instance, log } = scheduler({
      daily: async () => {
        calls++;
        if (calls <= 2) throw new Error('HA down');
      },
    });
    await instance.start();
    expect(log).toHaveBeenCalledWith('Calculation failed: Error: HA down');
    await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS - 1);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS);
    expect(calls).toBe(3);
    // It succeeded: no more retries, and the next daily run is tomorrow.
    await vi.advanceTimersByTimeAsync(5 * HOUR);
    expect(calls).toBe(3);
    expect(RETRY_DELAY_MS).toBeLessThan(TICK_GUARD);
    instance.stop();
  });

  it('retries a failed recalculation', async () => {
    let calls = 0;
    const { instance } = scheduler({
      recalculate: async () => {
        calls++;
        if (calls === 1) throw new Error('store write failed');
      },
    });
    await instance.start();
    instance.requestRecalculation();
    await vi.advanceTimersByTimeAsync(RECALC_DELAY_MS + RETRY_DELAY_MS);
    expect(calls).toBe(2);
    instance.stop();
  });

  it('stops retrying once stopped', async () => {
    let calls = 0;
    const { instance } = scheduler({
      daily: async () => {
        calls++;
        throw new Error('HA down');
      },
    });
    await instance.start();
    instance.stop();
    await vi.advanceTimersByTimeAsync(10 * RETRY_DELAY_MS);
    expect(calls).toBe(1);
  });

  it('R26: a steady stream of changes is calculated within 30 s, and every change within 1 minute', async () => {
    const { instance, runs } = scheduler();
    await instance.start();
    const changes: number[] = [];
    // A change every 2 s for 2 minutes: shorter than the 5 s debounce, so it never settles.
    for (let i = 0; i < 60; i++) {
      changes.push(Date.now());
      instance.requestRecalculation();
      await vi.advanceTimersByTimeAsync(2000);
    }
    await vi.advanceTimersByTimeAsync(MINUTE);
    const recalcs = runs.filter((run) => run.kind === 'recalculate').map((run) => run.at);
    expect(recalcs[0]! - changes[0]!).toBeLessThanOrEqual(MAX_RECALC_WAIT_MS);
    for (const changedAt of changes) {
      expect(recalcs.some((at) => at >= changedAt && at - changedAt <= MINUTE)).toBe(true);
    }
    instance.stop();
  });

  it('runs a change that arrives during a run after it', async () => {
    let release!: () => void;
    const { instance, runs } = scheduler({
      daily: () => new Promise<void>((resolve) => (release = resolve)),
    });
    const started = instance.start();
    instance.requestRecalculation();
    await vi.advanceTimersByTimeAsync(RECALC_DELAY_MS);
    expect(runs).toEqual([]);
    release();
    await started;
    await vi.advanceTimersByTimeAsync(0);
    expect(runs.map((run) => run.kind)).toEqual(['recalculate']);
    instance.stop();
  });
});
