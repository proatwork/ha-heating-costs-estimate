/**
 * Home Assistant Core client over the Supervisor WebSocket proxy: config, entity list, hourly
 * statistics with a history fallback, thermostat targets (R3, R11–R13, R35, R38). Readings in
 * °F are converted to °C here, at the I/O edge.
 */
import type { EntitiesResponse, EntityOption } from '../shared/api.js';
import { absoluteToC } from '../shared/units.js';
import {
  addDays,
  groupByLocalDay,
  MS_PER_HOUR,
  startOfLocalDay,
  type HourlyPoint,
} from '../core/dates.js';
import { mean, roundTo } from '../core/math.js';
import { pruneThermostatRecord } from './store.js';
import type { IsoDate, LogFn, ThermostatRecordEntry, UnitSystem } from '../core/types.js';

export const SUPERVISOR_WS_URL = 'ws://supervisor/core/websocket';
/** Delay before a reconnect; well inside the 1 minute of R29. */
export const RECONNECT_DELAY_MS = 5_000;
export const CALL_TIMEOUT_MS = 60_000;
export const HA_STARTED_EVENT = 'homeassistant_started';
/** Decimals of the location before it leaves HA (R3). */
export const LOCATION_DECIMALS = 2;
const TEMPERATURE_DEVICE_CLASS = 'temperature';
const CLIMATE_PREFIX = 'climate.';
const SENSOR_PREFIX = 'sensor.';
const FAHRENHEIT = '°F';
const CELSIUS = '°C';
export const NOT_CONNECTED_MESSAGE = 'Home Assistant is not connected';
const MS_PER_SECOND = 1000;

/** The subset of the WHATWG WebSocket that the client uses (Node 24 has it globally). */
export interface WebSocketLike {
  send(data: string): void;
  close(): void;
  addEventListener(
    type: 'open' | 'message' | 'close' | 'error',
    listener: (event: { data?: unknown }) => void,
  ): void;
}
export type WebSocketFactory = (url: string) => WebSocketLike;

export interface Timers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const realTimers: Timers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

export interface HaConfig {
  latitude: number;
  longitude: number;
  timeZone: string;
  /** Empty when HA reports no currency (logged as an error). */
  currency: string;
  unitSystem: UnitSystem;
}

interface HaState {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: unknown;
}

export interface HaClientOptions {
  token: string;
  log: LogFn;
  url?: string;
  createSocket?: WebSocketFactory;
  timers?: Timers;
  reconnectDelayMs?: number;
}

/** A step of a state history: the value from `startMs` until the next step; null = no value. */
interface Step {
  startMs: number;
  value: number | null;
}

export function roundCoordinate(value: number): number {
  return roundTo(value, LOCATION_DECIMALS);
}

function unitOf(unit: unknown, fallback: UnitSystem): UnitSystem {
  if (unit === FAHRENHEIT) return 'imperial';
  if (unit === CELSIUS) return 'metric';
  return fallback;
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Time-weighted hourly means of a step series between startMs and endMs. */
export function hourlyMeansFromSteps(steps: readonly Step[], startMs: number, endMs: number) {
  const hours = new Map<number, { integral: number; covered: number }>();
  steps.forEach((step, i) => {
    if (step.value === null) return;
    const segmentStart = Math.max(step.startMs, startMs);
    const segmentEnd = Math.min(steps[i + 1]?.startMs ?? endMs, endMs);
    for (let t = segmentStart; t < segmentEnd;) {
      const hour = Math.floor(t / MS_PER_HOUR) * MS_PER_HOUR;
      const next = Math.min(hour + MS_PER_HOUR, segmentEnd);
      const bucket = hours.get(hour) ?? { integral: 0, covered: 0 };
      bucket.integral += step.value * (next - t);
      bucket.covered += next - t;
      hours.set(hour, bucket);
      t = next;
    }
  });
  return [...hours.entries()]
    .sort(([a], [b]) => a - b)
    .map(([startMs, bucket]): HourlyPoint => ({
      startMs,
      value: bucket.integral / bucket.covered,
    }));
}

export class HaClient {
  private socket: WebSocketLike | null = null;
  /** True between `auth_ok` and the close of that socket; calls are refused otherwise. */
  private authenticated = false;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly eventHandlers = new Map<number, (event: unknown) => void>();
  private readonly subscriptions: { eventType: string; handler: (event: unknown) => void }[] = [];
  private readonly reconnectHandlers: (() => void)[] = [];
  private connectedOnce = false;
  private stopped = false;
  private readonly url: string;
  private readonly createSocket: WebSocketFactory;
  private readonly timers: Timers;
  private readonly reconnectDelayMs: number;
  private resolveStart: (() => void) | null = null;

  constructor(private readonly options: HaClientOptions) {
    this.url = options.url ?? SUPERVISOR_WS_URL;
    this.createSocket = options.createSocket ?? ((url) => new WebSocket(url) as WebSocketLike);
    this.timers = options.timers ?? realTimers;
    this.reconnectDelayMs = options.reconnectDelayMs ?? RECONNECT_DELAY_MS;
  }

  /** Connects; resolves after the first successful auth. Reconnects on its own after that. */
  start(): Promise<void> {
    return new Promise((resolve) => {
      this.resolveStart = resolve;
      this.connect();
    });
  }

  stop(): void {
    this.stopped = true;
    this.socket?.close();
  }

  /** Runs after every reconnect: HA may have restarted (R29). */
  onReconnect(handler: () => void): void {
    this.reconnectHandlers.push(handler);
  }

  /** Subscribes to an HA event type, now and again after every reconnect. */
  async subscribe(eventType: string, handler: (event: unknown) => void): Promise<void> {
    this.subscriptions.push({ eventType, handler });
    await this.sendSubscription(eventType, handler);
  }

  private async sendSubscription(eventType: string, handler: (event: unknown) => void) {
    const id = this.nextId++;
    this.eventHandlers.set(id, handler);
    try {
      await this.request(id, { type: 'subscribe_events', event_type: eventType });
    } catch (error) {
      this.eventHandlers.delete(id);
      throw error;
    }
  }

  private connect(): void {
    if (this.stopped) return;
    const socket = this.createSocket(this.url);
    this.socket = socket;
    this.authenticated = false;
    socket.addEventListener('message', (event) => this.onMessage(socket, event.data));
    socket.addEventListener('close', () => this.onClose(socket));
    socket.addEventListener('error', () => undefined);
  }

  private onClose(socket: WebSocketLike): void {
    if (this.socket !== socket) return;
    this.socket = null;
    this.authenticated = false;
    for (const [id, pending] of this.pending) {
      this.timers.clearTimeout(pending.timer);
      pending.reject(new Error('Home Assistant connection closed'));
      this.pending.delete(id);
    }
    this.eventHandlers.clear();
    if (this.stopped) return;
    this.options.log('Home Assistant connection closed; reconnecting.');
    this.timers.setTimeout(() => this.connect(), this.reconnectDelayMs);
  }

  private onMessage(socket: WebSocketLike, data: unknown): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(data));
    } catch {
      return;
    }
    for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
      this.handle(socket, message as Record<string, unknown>);
    }
  }

  private handle(socket: WebSocketLike, message: Record<string, unknown>): void {
    switch (message.type) {
      case 'auth_required':
        socket.send(JSON.stringify({ type: 'auth', access_token: this.options.token }));
        return;
      case 'auth_invalid':
        this.options.log(`Home Assistant rejected the token: ${String(message.message)}`);
        socket.close();
        return;
      case 'auth_ok':
        if (this.socket !== socket) return;
        // Set first: the re-subscriptions after a reconnect are calls.
        this.authenticated = true;
        void this.onAuthenticated();
        return;
      case 'result': {
        const pending = this.pending.get(Number(message.id));
        if (!pending) return;
        this.pending.delete(Number(message.id));
        this.timers.clearTimeout(pending.timer);
        if (message.success) pending.resolve(message.result);
        else pending.reject(new Error(`Home Assistant error: ${JSON.stringify(message.error)}`));
        return;
      }
      case 'event':
        this.eventHandlers.get(Number(message.id))?.(message.event);
        return;
    }
  }

  private async onAuthenticated(): Promise<void> {
    const reconnect = this.connectedOnce;
    this.connectedOnce = true;
    if (!reconnect) {
      this.options.log('Connected to Home Assistant.');
      this.resolveStart?.();
      this.resolveStart = null;
      return;
    }
    this.options.log('Reconnected to Home Assistant.');
    // Each subscription on its own, so one failure does not skip the others.
    for (const { eventType, handler } of this.subscriptions) {
      try {
        await this.sendSubscription(eventType, handler);
      } catch (error) {
        this.options.log(`Subscribing to ${eventType} failed after reconnect: ${String(error)}`);
      }
    }
    for (const handler of this.reconnectHandlers) handler();
  }

  /** Sends a command; refused until the connection is authenticated (`auth_ok`). */
  private request(id: number, message: Record<string, unknown>): Promise<unknown> {
    const socket = this.socket;
    if (!socket || !this.authenticated) return Promise.reject(new Error(NOT_CONNECTED_MESSAGE));
    return new Promise((resolve, reject) => {
      const timer = this.timers.setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Home Assistant did not answer ${String(message.type)}`));
      }, CALL_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      try {
        socket.send(JSON.stringify({ ...message, id }));
      } catch (error) {
        this.timers.clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  /** Sends a command and returns its result. */
  call<T>(message: Record<string, unknown>): Promise<T> {
    return this.request(this.nextId++, message) as Promise<T>;
  }

  /** Location rounded to 2 decimals (R3), time zone, currency and unit system. */
  async getConfig(): Promise<HaConfig> {
    const config = await this.call<Record<string, unknown>>({ type: 'get_config' });
    const unitSystem = config.unit_system as Record<string, unknown> | undefined;
    const currency = typeof config.currency === 'string' ? config.currency : '';
    if (currency === '') {
      this.options.log('Error: Home Assistant reports no currency; the cost sensors have no unit.');
    }
    return {
      latitude: roundCoordinate(Number(config.latitude)),
      longitude: roundCoordinate(Number(config.longitude)),
      timeZone: String(config.time_zone),
      currency,
      unitSystem: unitSystem?.temperature === FAHRENHEIT ? 'imperial' : 'metric',
    };
  }

  private states(): Promise<HaState[]> {
    return this.call<HaState[]>({ type: 'get_states' });
  }

  /** Temperature sensors and climate entities for the settings pickers. */
  async entities(): Promise<EntitiesResponse> {
    const option = (state: HaState): EntityOption => {
      const { friendly_name: name, unit_of_measurement: unit } = state.attributes;
      return {
        entityId: state.entity_id,
        name: typeof name === 'string' ? name : state.entity_id,
        unit: typeof unit === 'string' ? unit : null,
      };
    };
    const states = await this.states();
    return {
      // The sensor domain only: number.* entities (a fridge setpoint, a comfort range) also
      // carry device_class temperature, and they are settings, not readings.
      sensors: states
        .filter((state) => state.entity_id.startsWith(SENSOR_PREFIX))
        .filter((state) => state.attributes.device_class === TEMPERATURE_DEVICE_CLASS)
        .map(option),
      climates: states.filter((state) => state.entity_id.startsWith(CLIMATE_PREFIX)).map(option),
    };
  }

  /**
   * Entity IDs that settings may name. Wider than the picker list: any temperature entity, so a
   * sensor chosen before the picker narrowed to the sensor domain still saves.
   */
  async configurableEntities(): Promise<ReadonlySet<string>> {
    const states = await this.states();
    return new Set(
      states
        .filter(
          (state) =>
            state.attributes.device_class === TEMPERATURE_DEVICE_CLASS ||
            state.entity_id.startsWith(CLIMATE_PREFIX),
        )
        .map((state) => state.entity_id),
    );
  }

  /** Current target temperatures of the thermostats that have one, °C (R13). */
  async currentTargets(climateIds: readonly string[], unit: UnitSystem): Promise<number[]> {
    if (climateIds.length === 0) return [];
    const wanted = new Set(climateIds);
    const targets: number[] = [];
    for (const state of await this.states()) {
      if (!wanted.has(state.entity_id)) continue;
      const target = toNumber(state.attributes.temperature);
      if (target !== null) targets.push(absoluteToC(target, unit));
    }
    return targets;
  }

  /**
   * Hourly mean values in °C. Entities with long-term statistics use them; others (no
   * `state_class: measurement`) fall back to hourly means computed from the state history.
   */
  async hourlyMeans(
    entityIds: readonly string[],
    startMs: number,
    endMs: number,
    unit: UnitSystem,
  ): Promise<Map<string, HourlyPoint[]>> {
    const result = new Map<string, HourlyPoint[]>();
    if (entityIds.length === 0) return result;
    // HA converts the statistics to °C itself, so their values need no conversion here.
    const statistics = await this.call<
      Record<string, { start: number | string; mean?: number | null }[]>
    >({
      type: 'recorder/statistics_during_period',
      start_time: new Date(startMs).toISOString(),
      end_time: new Date(endMs).toISOString(),
      statistic_ids: entityIds,
      period: 'hour',
      types: ['mean'],
      units: { temperature: CELSIUS },
    });
    const missing: string[] = [];
    for (const id of entityIds) {
      const rows = statistics?.[id] ?? [];
      const points: HourlyPoint[] = [];
      for (const row of rows) {
        const value = toNumber(row.mean);
        const start = typeof row.start === 'number' ? row.start : Date.parse(row.start);
        if (value !== null && Number.isFinite(start)) points.push({ startMs: start, value });
      }
      if (points.length > 0) result.set(id, points);
      else missing.push(id);
    }
    if (missing.length > 0) {
      // The state history is in each entity's own unit.
      const units = new Map<string, UnitSystem>();
      for (const state of await this.states()) {
        units.set(state.entity_id, unitOf(state.attributes.unit_of_measurement, unit));
      }
      const steps = await this.history(missing, startMs, endMs, (entry) => toNumber(entry.s));
      for (const id of missing) {
        const entityUnit = units.get(id) ?? unit;
        const points = hourlyMeansFromSteps(steps.get(id) ?? [], startMs, endMs).map((point) => ({
          startMs: point.startMs,
          value: absoluteToC(point.value, entityUnit),
        }));
        result.set(id, points);
      }
    }
    return result;
  }

  /** Hourly means of the thermostats' target temperatures, °C, from the state history (R12). */
  async targetHourlyMeans(
    climateIds: readonly string[],
    startMs: number,
    endMs: number,
    unit: UnitSystem,
  ): Promise<Map<string, HourlyPoint[]>> {
    const result = new Map<string, HourlyPoint[]>();
    if (climateIds.length === 0) return result;
    const steps = await this.history(
      climateIds,
      startMs,
      endMs,
      (entry) => toNumber((entry.a as Record<string, unknown> | undefined)?.temperature),
      true,
    );
    for (const id of climateIds) {
      result.set(
        id,
        hourlyMeansFromSteps(steps.get(id) ?? [], startMs, endMs).map((point) => ({
          startMs: point.startMs,
          value: absoluteToC(point.value, unit),
        })),
      );
    }
    return result;
  }

  private async history(
    entityIds: readonly string[],
    startMs: number,
    endMs: number,
    valueOf: (entry: Record<string, unknown>) => number | null,
    withAttributes = false,
  ): Promise<Map<string, Step[]>> {
    const response = await this.call<Record<string, Record<string, unknown>[]>>({
      type: 'history/history_during_period',
      start_time: new Date(startMs).toISOString(),
      end_time: new Date(endMs).toISOString(),
      entity_ids: entityIds,
      minimal_response: !withAttributes,
      no_attributes: !withAttributes,
      significant_changes_only: !withAttributes,
    });
    const result = new Map<string, Step[]>();
    for (const id of entityIds) {
      const steps: Step[] = [];
      let lastValue: number | null = null;
      for (const entry of response?.[id] ?? []) {
        const seconds = toNumber(entry.lu ?? entry.lc);
        if (seconds === null) continue;
        // Attribute-less entries of a full response repeat the last known attributes.
        const value: number | null =
          withAttributes && entry.a === undefined ? lastValue : valueOf(entry);
        lastValue = value;
        steps.push({ startMs: seconds * MS_PER_SECOND, value });
      }
      result.set(id, steps);
    }
    return result;
  }
}

/** Daily means of hourly values per local day. */
export function dailyMeans(
  points: readonly HourlyPoint[],
  timeZone: string,
): Record<IsoDate, number> {
  const days: Record<IsoDate, number> = {};
  for (const [day, values] of Object.entries(groupByLocalDay(points, timeZone))) {
    const value = mean(values);
    if (value !== null) days[day] = value;
  }
  return days;
}

export interface RecordTargetsInput {
  record: readonly ThermostatRecordEntry[];
  thermostats: readonly string[];
  today: IsoDate;
  timeZone: string;
  unit: UnitSystem;
}

/**
 * Records yesterday's daily mean target of each thermostat once (R35) and drops days older than
 * 90 days. Returns null when nothing changed.
 */
export async function recordYesterdayTargets(
  ha: Pick<HaClient, 'targetHourlyMeans'>,
  input: RecordTargetsInput,
): Promise<ThermostatRecordEntry[] | null> {
  const yesterday = addDays(input.today, -1);
  const pruned = pruneThermostatRecord(input.record, input.today);
  const todo = input.thermostats.filter(
    (id) => !pruned.some((entry) => entry.date === yesterday && entry.entityId === id),
  );
  if (todo.length === 0) return pruned.length === input.record.length ? null : pruned;
  const startMs = startOfLocalDay(yesterday, input.timeZone);
  const endMs = startOfLocalDay(input.today, input.timeZone);
  const hourly = await ha.targetHourlyMeans(todo, startMs, endMs, input.unit);
  const added: ThermostatRecordEntry[] = [];
  for (const id of todo) {
    const meanC = dailyMeans(hourly.get(id) ?? [], input.timeZone)[yesterday];
    if (meanC !== undefined) added.push({ date: yesterday, entityId: id, meanC });
  }
  if (added.length === 0 && pruned.length === input.record.length) return null;
  return [...pruned, ...added];
}
