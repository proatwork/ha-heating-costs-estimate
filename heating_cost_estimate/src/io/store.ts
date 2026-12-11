/**
 * The add-on store (R10): one JSON file in the data directory with a schema version. Writes are
 * atomic (temp file, flush, rename, then flush the directory), so a write cut short leaves the
 * old file valid.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_SETTINGS, type Projection } from '../shared/api.js';
import { addDays } from '../core/dates.js';
import type {
  Bill,
  IsoDate,
  LogFn,
  PriceChange,
  Settings,
  ThermostatRecordEntry,
  WeatherCache,
} from '../core/types.js';

export const SCHEMA_VERSION = 1;
/** Environment variable that overrides the data directory (tests, local runs). */
export const DATA_DIR_ENV = 'DATA_DIR';
export const DEFAULT_DATA_DIR = '/data';
export const STORE_FILE = 'store.json';
/** Days of thermostat record kept (R35). */
export const THERMOSTAT_RECORD_DAYS = 90;
const CORRUPT_SUFFIX = '.corrupt';
const TEMP_SUFFIX = '.tmp';

export interface StoreData {
  schemaVersion: number;
  settings: Settings;
  bills: Bill[];
  priceChanges: PriceChange[];
  override: IsoDate | null;
  thermostatRecord: ThermostatRecordEntry[];
  projections: Projection[];
  weather: WeatherCache;
}

export function emptyWeatherCache(): WeatherCache {
  return {
    location: null,
    historical: {},
    completeYears: [],
    forecast: {},
    archiveFetchedOn: null,
    forecastFetchedOn: null,
    archiveFirstYear: null,
    archiveEverAnswered: false,
    archiveFailed: false,
    forecastFailed: false,
    archiveFailedAt: null,
    forecastFailedAt: null,
  };
}

export function emptyStore(): StoreData {
  return {
    schemaVersion: SCHEMA_VERSION,
    settings: { ...DEFAULT_SETTINGS },
    bills: [],
    priceChanges: [],
    override: null,
    thermostatRecord: [],
    projections: [],
    weather: emptyWeatherCache(),
  };
}

/** Raised for a store file written by a newer version of the add-on; the add-on must not start. */
export class NewerSchemaError extends Error {}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * True when the parsed file has the shape of the store: an object whose known fields, when
 * present, have the right type. Missing fields are filled by `normalize`.
 */
function hasStoreShape(raw: unknown): raw is Partial<StoreData> {
  if (!isObject(raw)) return false;
  const arrays = ['bills', 'priceChanges', 'thermostatRecord', 'projections'] as const;
  const objects = ['settings', 'weather'] as const;
  return (
    (raw.schemaVersion === undefined || typeof raw.schemaVersion === 'number') &&
    arrays.every((key) => raw[key] === undefined || Array.isArray(raw[key])) &&
    objects.every((key) => raw[key] === undefined || isObject(raw[key])) &&
    (raw.override === undefined || raw.override === null || typeof raw.override === 'string')
  );
}

/** Fills fields a file from an older version lacks with their defaults. */
function normalize(raw: Partial<StoreData>): StoreData {
  const empty = emptyStore();
  return {
    schemaVersion: SCHEMA_VERSION,
    settings: { ...empty.settings, ...raw.settings },
    // Bills stored before 0.3.0 have no actual amount.
    bills: (raw.bills ?? empty.bills).map((bill) => ({
      ...bill,
      actualAmount: bill.actualAmount ?? null,
    })),
    priceChanges: raw.priceChanges ?? empty.priceChanges,
    override: raw.override ?? null,
    thermostatRecord: raw.thermostatRecord ?? empty.thermostatRecord,
    projections: raw.projections ?? empty.projections,
    weather: { ...empty.weather, ...raw.weather },
  };
}

/** Drops thermostat record days older than 90 days before today (R35). */
export function pruneThermostatRecord(
  record: readonly ThermostatRecordEntry[],
  today: IsoDate,
): ThermostatRecordEntry[] {
  const oldest = addDays(today, -THERMOSTAT_RECORD_DAYS);
  return record.filter((entry) => entry.date >= oldest);
}

export function dataDir(env: NodeJS.ProcessEnv = process.env): string {
  return env[DATA_DIR_ENV] || DEFAULT_DATA_DIR;
}

/** Writes a file completely and flushes it to disk. */
export type WriteFileFn = (path: string, content: string) => Promise<void>;

async function writeAndSync(path: string, content: string): Promise<void> {
  const handle = await open(path, 'w');
  try {
    await handle.writeFile(content, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Flushes a directory, so a rename inside it survives a power cut. */
async function syncDir(dir: string): Promise<void> {
  const handle = await open(dir, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Name for a corrupt store file moved aside: the time keeps an earlier one from being replaced. */
function corruptName(path: string, nowMs: number): string {
  const stamp = new Date(nowMs).toISOString().replace(/[:.]/g, '-');
  return `${path}.${stamp}${CORRUPT_SUFFIX}`;
}

/** Deletes temp files that a crash during a write left behind. */
async function removeLeftoverTemps(dir: string, log: LogFn): Promise<void> {
  for (const name of await readdir(dir)) {
    if (!name.startsWith(`${STORE_FILE}.`) || !name.endsWith(TEMP_SUFFIX)) continue;
    await unlink(join(dir, name)).catch((error: unknown) =>
      log(`Could not delete the leftover file ${name}: ${String(error)}`),
    );
  }
}

/** Parses the file content; null when it is not JSON or not shaped like the store. */
function parseStore(text: string): Partial<StoreData> | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  return hasStoreShape(raw) ? raw : null;
}

export interface StoreOptions {
  log: LogFn;
  /** Injected in tests to simulate a write that is cut short. */
  writeFile?: WriteFileFn;
  /** Clock for the name of a corrupt file moved aside. */
  now?: () => number;
}

export class Store {
  private current: StoreData;
  private queue: Promise<void> = Promise.resolve();

  private constructor(
    private readonly dir: string,
    private readonly path: string,
    data: StoreData,
    private readonly writeFile: WriteFileFn,
    private readonly log: LogFn,
  ) {
    this.current = data;
  }

  /**
   * Loads the store. A missing file gives an empty store. A file that is not valid JSON or not
   * shaped like the store is moved aside and the store starts empty. A read error (EACCES, EIO)
   * and a file from a newer add-on version throw, so the add-on stops and overwrites nothing.
   */
  static async open(dir: string, options: StoreOptions): Promise<Store> {
    await mkdir(dir, { recursive: true });
    await removeLeftoverTemps(dir, options.log);
    const path = join(dir, STORE_FILE);
    let text: string | null = null;
    try {
      text = await readFile(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    let data = emptyStore();
    if (text !== null) {
      const raw = parseStore(text);
      if (raw === null) {
        const aside = corruptName(path, (options.now ?? Date.now)());
        options.log(`Store file ${path} is corrupt; moved to ${aside}; starting empty.`);
        await rename(path, aside);
      } else if ((raw.schemaVersion ?? SCHEMA_VERSION) > SCHEMA_VERSION) {
        const message =
          `Store file ${path} has schema version ${raw.schemaVersion}, newer than this ` +
          `add-on's ${SCHEMA_VERSION}. Update the add-on, or restore a backup; the file is left as is.`;
        options.log(message);
        throw new NewerSchemaError(message);
      } else {
        data = normalize(raw);
      }
    }
    return new Store(dir, path, data, options.writeFile ?? writeAndSync, options.log);
  }

  get data(): Readonly<StoreData> {
    return this.current;
  }

  /**
   * Applies a change and writes the file. Changes run one after another, each on the data the
   * previous one left, so concurrent requests never lose an update. A change that returns the
   * same object writes nothing.
   */
  update(change: (data: StoreData) => StoreData): Promise<void> {
    const run = this.queue.then(async () => {
      const next = change(this.current);
      if (next === this.current) return;
      await this.write(next);
      this.current = next;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Resolves when every update queued so far has finished (shutdown). */
  flush(): Promise<void> {
    return this.queue;
  }

  private async write(data: StoreData): Promise<void> {
    const temp = `${this.path}.${randomUUID()}${TEMP_SUFFIX}`;
    try {
      await this.writeFile(temp, JSON.stringify(data));
      await rename(temp, this.path);
    } catch (error) {
      await unlink(temp).catch(() => undefined);
      throw error;
    }
    // The new file is in place; a failed directory flush only weakens durability, so it is logged.
    await syncDir(this.dir).catch((error: unknown) =>
      this.log(`Flushing the data directory failed: ${String(error)}`),
    );
  }
}
