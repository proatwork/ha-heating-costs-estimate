import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDays } from '../src/core/dates.js';
import {
  DEFAULT_DATA_DIR,
  NewerSchemaError,
  SCHEMA_VERSION,
  STORE_FILE,
  Store,
  dataDir,
  pruneThermostatRecord,
  type StoreData,
} from '../src/io/store.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hce-store-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** AC12: two bills, one price change, an override, 10 days of record, 10 projections. */
function fill(data: StoreData): StoreData {
  return {
    ...data,
    bills: [
      {
        id: '2026-10-01',
        start: '2026-10-01',
        end: '2026-10-31',
        amount: 900,
        estimated: false,
        actualAmount: null,
      },
      {
        id: '2026-11-01',
        start: '2026-11-01',
        end: '2026-11-30',
        amount: 1388,
        estimated: true,
        actualAmount: null,
      },
    ],
    priceChanges: [{ id: '2026-11-16', date: '2026-11-16', percent: 10 }],
    override: '2027-01-15',
    thermostatRecord: Array.from({ length: 10 }, (_, i) => ({
      date: addDays('2026-11-29', i),
      entityId: 'climate.living',
      meanC: 20 + i / 10,
    })),
    projections: Array.from({ length: 10 }, (_, i) => ({
      date: addDays('2026-12-01', i),
      value: 2300 + i,
      cycleStart: '2026-12-01',
      cycleEnd: '2026-12-31',
    })),
    settings: { ...data.settings, normalsYears: 5 },
  };
}

describe('store (R10)', () => {
  it('AC12: a reload after a restart keeps every item', async () => {
    const log = vi.fn();
    const store = await Store.open(dir, { log });
    await store.update(fill);
    // Nothing logged: the file and directory flushes worked.
    expect(log).not.toHaveBeenCalled();
    const reloaded = await Store.open(dir, { log: vi.fn() });
    expect(reloaded.data).toEqual(store.data);
    expect(reloaded.data.bills).toHaveLength(2);
    expect(reloaded.data.thermostatRecord).toHaveLength(10);
    expect(reloaded.data.projections).toHaveLength(10);
    expect(reloaded.data.override).toBe('2027-01-15');
  });

  it('keeps the schema version in the file and fills fields an older file lacks', async () => {
    const store = await Store.open(dir, { log: vi.fn() });
    await store.update(fill);
    const raw = JSON.parse(await readFile(join(dir, STORE_FILE), 'utf8'));
    expect(raw.schemaVersion).toBe(SCHEMA_VERSION);

    await writeFile(join(dir, STORE_FILE), JSON.stringify({ schemaVersion: 1, bills: raw.bills }));
    const old = await Store.open(dir, { log: vi.fn() });
    expect(old.data.bills).toEqual(raw.bills);
    expect(old.data.projections).toEqual([]);
    expect(old.data.settings.cycleStartDay).toBe(1);
  });

  it('gives bills stored before 0.3.0 no actual amount', async () => {
    const bill = {
      id: '2026-11-01',
      start: '2026-11-01',
      end: '2026-11-30',
      amount: 1,
      estimated: true,
    };
    await writeFile(join(dir, STORE_FILE), JSON.stringify({ schemaVersion: 1, bills: [bill] }));
    const old = await Store.open(dir, { log: vi.fn() });
    expect(old.data.bills).toEqual([{ ...bill, actualAmount: null }]);
  });

  it('a write cut in half leaves the old file valid', async () => {
    const store = await Store.open(dir, { log: vi.fn() });
    await store.update(fill);
    const before = await readFile(join(dir, STORE_FILE), 'utf8');

    const cut = await Store.open(dir, {
      log: vi.fn(),
      writeFile: async (path, content) => {
        await writeFile(path, content.slice(0, content.length / 2));
        throw new Error('power cut');
      },
    });
    await expect(cut.update((data) => ({ ...data, bills: [] }))).rejects.toThrow('power cut');
    expect(await readFile(join(dir, STORE_FILE), 'utf8')).toBe(before);
    expect(cut.data.bills).toHaveLength(2);

    // A crash leaves the half-written temp file behind; the next start ignores and deletes it.
    await writeFile(join(dir, `${STORE_FILE}.crash.tmp`), before.slice(0, before.length / 2));
    await writeFile(join(dir, 'other.tmp'), 'not ours');
    const restarted = await Store.open(dir, { log: vi.fn() });
    expect(restarted.data.bills).toHaveLength(2);
    expect((await readdir(dir)).sort()).toEqual(['other.tmp', STORE_FILE]);
  });

  it('moves a corrupt file aside under a timestamped name, logs it and starts empty', async () => {
    const now = Date.parse('2026-12-09T10:20:30.456Z');
    for (const [i, content] of ['{"bills": [', 'null', '[]', '{"bills": 5}'].entries()) {
      await writeFile(join(dir, STORE_FILE), content);
      const log = vi.fn();
      const store = await Store.open(dir, { log, now: () => now + i * 1000 });
      expect(store.data.bills).toEqual([]);
      expect(log).toHaveBeenCalledTimes(1);
    }
    expect((await readdir(dir)).sort()).toEqual([
      `${STORE_FILE}.2026-12-09T10-20-30-456Z.corrupt`,
      `${STORE_FILE}.2026-12-09T10-20-31-456Z.corrupt`,
      `${STORE_FILE}.2026-12-09T10-20-32-456Z.corrupt`,
      `${STORE_FILE}.2026-12-09T10-20-33-456Z.corrupt`,
    ]);
  });

  it('rethrows a read error instead of treating the file as corrupt', async () => {
    // A directory in place of the file makes the read fail with EISDIR, an I/O error.
    await mkdir(join(dir, STORE_FILE));
    const log = vi.fn();
    await expect(Store.open(dir, { log })).rejects.toMatchObject({ code: 'EISDIR' });
    expect(await readdir(dir)).toEqual([STORE_FILE]);
  });

  it('refuses to start on a file from a newer version and leaves it as is', async () => {
    const content = JSON.stringify({ schemaVersion: SCHEMA_VERSION + 1, bills: [] });
    await writeFile(join(dir, STORE_FILE), content);
    const log = vi.fn();
    await expect(Store.open(dir, { log })).rejects.toBeInstanceOf(NewerSchemaError);
    expect(String(log.mock.calls[0]?.[0])).toContain('newer');
    expect(await readFile(join(dir, STORE_FILE), 'utf8')).toBe(content);
    expect(await readdir(dir)).toEqual([STORE_FILE]);
  });

  it('flush waits for the queued updates', async () => {
    const store = await Store.open(dir, { log: vi.fn() });
    void store.update(fill);
    await store.flush();
    const raw = JSON.parse(await readFile(join(dir, STORE_FILE), 'utf8'));
    expect(raw.bills).toHaveLength(2);
  });

  it('runs updates one after another', async () => {
    const store = await Store.open(dir, { log: vi.fn() });
    await Promise.all([
      store.update((data) => ({ ...data, override: '2027-01-01' })),
      store.update((data) => ({ ...data, priceChanges: [{ id: 'a', date: 'a', percent: 1 }] })),
    ]);
    const reloaded = await Store.open(dir, { log: vi.fn() });
    expect(reloaded.data.override).toBe('2027-01-01');
    expect(reloaded.data.priceChanges).toHaveLength(1);
  });

  it('takes the data directory from the environment, /data by default', () => {
    expect(dataDir({})).toBe(DEFAULT_DATA_DIR);
    expect(dataDir({ DATA_DIR: dir })).toBe(dir);
  });
});

describe('thermostat record (R35, AC16b)', () => {
  it('drops days older than 90 days', () => {
    const today = '2026-12-09';
    const record = [100, 91, 90, 1].map((age) => ({
      date: addDays(today, -age),
      entityId: 'climate.living',
      meanC: 20,
    }));
    expect(pruneThermostatRecord(record, today).map((entry) => entry.date)).toEqual([
      addDays(today, -90),
      addDays(today, -1),
    ]);
  });
});
