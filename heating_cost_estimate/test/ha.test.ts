import { afterEach, describe, expect, it, vi } from 'vitest';
import { startOfLocalDay } from '../src/core/dates.js';
import {
  HaClient,
  HA_STARTED_EVENT,
  NOT_CONNECTED_MESSAGE,
  recordYesterdayTargets,
  type Timers,
} from '../src/io/ha.js';
import { FakeHaServer, waitFor } from './fakes/ha-server.js';

const TZ = 'Europe/Bucharest';
const HOUR = 3_600_000;
const DAY_START = startOfLocalDay('2026-12-08', TZ);
let client: HaClient | null = null;

async function connect(server: FakeHaServer, log = vi.fn()) {
  client = new HaClient({
    token: server.token,
    log,
    createSocket: server.createSocket,
    reconnectDelayMs: 0,
  });
  await client.start();
  return client;
}

afterEach(() => {
  client?.stop();
  client = null;
});

function states(server: FakeHaServer, list: unknown[]) {
  server.handlers.get_states = () => list;
}

describe('HA config (R3, R38)', () => {
  it('AC4: authenticates and rounds the location to 2 decimals; currency RON', async () => {
    const server = new FakeHaServer();
    server.handlers.get_config = () => ({
      latitude: 44.4268,
      longitude: 26.1025,
      time_zone: TZ,
      currency: 'RON',
      unit_system: { temperature: '°C' },
    });
    const ha = await connect(server);
    expect(await ha.getConfig()).toEqual({
      latitude: 44.43,
      longitude: 26.1,
      timeZone: TZ,
      currency: 'RON',
      unitSystem: 'metric',
    });
  });

  it('logs an error and uses an empty unit when HA reports no currency; detects imperial', async () => {
    const server = new FakeHaServer();
    server.handlers.get_config = () => ({
      latitude: 40.7128,
      longitude: -74.006,
      time_zone: 'America/New_York',
      unit_system: { temperature: '°F' },
    });
    const log = vi.fn();
    const config = await (await connect(server, log)).getConfig();
    expect(config.currency).toBe('');
    expect(config.unitSystem).toBe('imperial');
    expect(config.longitude).toBe(-74.01);
    expect(log.mock.calls.some(([line]) => String(line).includes('no currency'))).toBe(true);
  });

  it('rejects a command that HA answers with an error', async () => {
    const server = new FakeHaServer();
    const ha = await connect(server);
    await expect(ha.call({ type: 'nope' })).rejects.toThrow('unknown_command');
  });
});

describe('entities', () => {
  it('lists temperature sensors and climate entities', async () => {
    const server = new FakeHaServer();
    states(server, [
      {
        entity_id: 'sensor.outdoor',
        state: '4',
        attributes: {
          device_class: 'temperature',
          friendly_name: 'Outdoor',
          unit_of_measurement: '°C',
        },
      },
      { entity_id: 'sensor.power', state: '4', attributes: { device_class: 'power' } },
      { entity_id: 'climate.living', state: 'heat', attributes: { temperature: 21 } },
    ]);
    const ha = await connect(server);
    expect(await ha.entities()).toEqual({
      sensors: [{ entityId: 'sensor.outdoor', name: 'Outdoor', unit: '°C' }],
      climates: [{ entityId: 'climate.living', name: 'climate.living', unit: null }],
    });
  });

  it('still accepts a temperature entity outside the sensor domain for settings', async () => {
    const server = new FakeHaServer();
    states(server, [
      { entity_id: 'sensor.room', state: '21', attributes: { device_class: 'temperature' } },
      {
        entity_id: 'number.fridge_temperature',
        state: '4',
        attributes: { device_class: 'temperature' },
      },
      { entity_id: 'climate.living', state: 'heat', attributes: {} },
      { entity_id: 'light.kitchen', state: 'on', attributes: {} },
    ]);
    const ha = await connect(server);
    const known = await ha.configurableEntities();
    // The picker no longer offers number.*, but a setting that already names one must still save.
    expect([...known].sort()).toEqual([
      'climate.living',
      'number.fridge_temperature',
      'sensor.room',
    ]);
  });

  it('leaves out entities outside the sensor domain that have device class temperature', async () => {
    const server = new FakeHaServer();
    states(server, [
      {
        entity_id: 'sensor.room',
        state: '21',
        attributes: {
          device_class: 'temperature',
          friendly_name: 'Room',
          unit_of_measurement: '°C',
        },
      },
      {
        entity_id: 'number.fridge_temperature',
        state: '4',
        attributes: {
          device_class: 'temperature',
          friendly_name: 'Fridge',
          unit_of_measurement: '°C',
        },
      },
      {
        entity_id: 'climate.living',
        state: 'heat',
        attributes: { device_class: 'temperature', friendly_name: 'Living' },
      },
    ]);
    const ha = await connect(server);
    expect(await ha.entities()).toEqual({
      sensors: [{ entityId: 'sensor.room', name: 'Room', unit: '°C' }],
      climates: [{ entityId: 'climate.living', name: 'Living', unit: null }],
    });
  });

  it('reads the current thermostat targets in °C (R13, R38)', async () => {
    const server = new FakeHaServer();
    states(server, [
      { entity_id: 'climate.living', state: 'heat', attributes: { temperature: 69.8 } },
      { entity_id: 'climate.bed', state: 'off', attributes: { temperature: null } },
      { entity_id: 'climate.other', state: 'heat', attributes: { temperature: 80 } },
    ]);
    const ha = await connect(server);
    const targets = await ha.currentTargets(['climate.living', 'climate.bed'], 'imperial');
    expect(targets).toHaveLength(1);
    expect(targets[0]).toBeCloseTo(21, 9);
  });
});

describe('hourly values (R11, R12)', () => {
  it('uses statistics, and the history for entities without statistics', async () => {
    const server = new FakeHaServer();
    states(server, [
      { entity_id: 'sensor.outdoor', state: '4', attributes: { unit_of_measurement: '°C' } },
      { entity_id: 'sensor.room', state: '68', attributes: { unit_of_measurement: '°F' } },
    ]);
    server.handlers['recorder/statistics_during_period'] = () => ({
      'sensor.outdoor': [
        { start: DAY_START, end: DAY_START + HOUR, mean: 4.5 },
        { start: DAY_START + HOUR, end: DAY_START + 2 * HOUR, mean: null },
      ],
    });
    server.handlers['history/history_during_period'] = () => ({
      'sensor.room': [
        { s: '68', lu: DAY_START / 1000 },
        { s: '77', lu: (DAY_START + HOUR / 2) / 1000 },
        { s: 'unavailable', lu: (DAY_START + HOUR) / 1000 },
      ],
    });
    const ha = await connect(server);
    const result = await ha.hourlyMeans(
      ['sensor.outdoor', 'sensor.room'],
      DAY_START,
      DAY_START + 2 * HOUR,
      'metric',
    );
    expect(result.get('sensor.outdoor')).toEqual([{ startMs: DAY_START, value: 4.5 }]);
    // 20 °C for half an hour, 25 °C for half an hour; unavailable afterwards.
    expect(result.get('sensor.room')).toHaveLength(1);
    expect(result.get('sensor.room')?.[0]?.value).toBeCloseTo(22.5, 9);

    const [stats] = server.commandsOfType('recorder/statistics_during_period');
    expect(stats).toMatchObject({
      statistic_ids: ['sensor.outdoor', 'sensor.room'],
      period: 'hour',
      types: ['mean'],
    });
    const [history] = server.commandsOfType('history/history_during_period');
    expect(history).toMatchObject({
      entity_ids: ['sensor.room'],
      minimal_response: true,
      no_attributes: true,
    });
  });

  it('asks HA for statistics in °C and does not convert them again on a °F install (R38)', async () => {
    const server = new FakeHaServer();
    states(server, [
      { entity_id: 'sensor.outdoor', state: '41', attributes: { unit_of_measurement: '°F' } },
    ]);
    server.handlers['recorder/statistics_during_period'] = () => ({
      'sensor.outdoor': [{ start: new Date(DAY_START).toISOString(), mean: 5 }],
    });
    const ha = await connect(server);
    const result = await ha.hourlyMeans(
      ['sensor.outdoor'],
      DAY_START,
      DAY_START + HOUR,
      'imperial',
    );
    expect(result.get('sensor.outdoor')).toEqual([{ startMs: DAY_START, value: 5 }]);
    const [stats] = server.commandsOfType('recorder/statistics_during_period');
    expect(stats?.units).toEqual({ temperature: '°C' });
    // The entity units matter only for the history fallback, so no state list is read.
    expect(server.commandsOfType('get_states')).toHaveLength(0);
  });
});

describe('thermostat record (R35)', () => {
  it("records yesterday's mean target once a day", async () => {
    const server = new FakeHaServer();
    const yesterday = startOfLocalDay('2026-12-07', TZ);
    server.handlers['history/history_during_period'] = (message) => {
      expect(message).toMatchObject({ significant_changes_only: false, no_attributes: false });
      return {
        'climate.living': [
          { s: 'heat', a: { temperature: 22 }, lu: yesterday / 1000 },
          { s: 'heat', a: { temperature: 18 }, lu: (yesterday + 12 * HOUR) / 1000 },
        ],
      };
    };
    const ha = await connect(server);
    const input = {
      record: [{ date: '2026-08-01', entityId: 'climate.living', meanC: 20 }],
      thermostats: ['climate.living'],
      today: '2026-12-08',
      timeZone: TZ,
      unit: 'metric' as const,
    };
    const record = await recordYesterdayTargets(ha, input);
    // The 2026-08-01 day is older than 90 days and is dropped.
    expect(record).toEqual([{ date: '2026-12-07', entityId: 'climate.living', meanC: 20 }]);

    const again = await recordYesterdayTargets(ha, { ...input, record: record! });
    expect(again).toBeNull();
    expect(server.commandsOfType('history/history_during_period')).toHaveLength(1);
  });
});

describe('reconnects (R29)', () => {
  it('reconnects after an HA restart, resubscribes and reports it', async () => {
    const server = new FakeHaServer();
    const log = vi.fn();
    const ha = await connect(server, log);
    const started = vi.fn();
    const reconnected = vi.fn();
    ha.onReconnect(reconnected);
    await ha.subscribe(HA_STARTED_EVENT, started);

    server.restart();
    await waitFor(() => reconnected.mock.calls.length === 1);
    expect(server.sockets).toHaveLength(2);
    expect(server.commandsOfType('subscribe_events')).toHaveLength(2);

    server.fireEvent(HA_STARTED_EVENT);
    await waitFor(() => started.mock.calls.length === 1);
  });

  it('resends every other subscription when one fails after a reconnect', async () => {
    const server = new FakeHaServer();
    const log = vi.fn();
    const ha = await connect(server, log);
    const reconnected = vi.fn();
    ha.onReconnect(reconnected);
    await ha.subscribe('first_event', vi.fn());
    const second = vi.fn();
    await ha.subscribe('second_event', second);

    server.failingSubscriptions.add('first_event');
    server.restart();
    await waitFor(() => reconnected.mock.calls.length === 1);
    const resent = server.commandsOfType('subscribe_events').slice(2);
    expect(resent.map((command) => command.event_type)).toEqual(['first_event', 'second_event']);
    expect(log.mock.calls.some(([line]) => String(line).includes('first_event'))).toBe(true);
    server.fireEvent('second_event');
    await waitFor(() => second.mock.calls.length === 1);
  });

  it('fails pending calls when the connection drops', async () => {
    const server = new FakeHaServer();
    server.handlers.slow = () => {
      server.restart();
      return null;
    };
    const ha = await connect(server);
    await expect(ha.call({ type: 'slow' })).rejects.toThrow('closed');
  });
});

/** Timers that count the pending ones, to prove no call leaks its timer. */
function countingTimers() {
  const active = new Set<unknown>();
  const timers: Timers = {
    setTimeout: (callback, ms) => {
      const handle = setTimeout(() => {
        active.delete(handle);
        callback();
      }, ms);
      active.add(handle);
      return handle;
    },
    clearTimeout: (handle) => {
      active.delete(handle);
      clearTimeout(handle as NodeJS.Timeout);
    },
  };
  return { timers, active };
}

describe('calls before authentication', () => {
  it('rejects calls with "not connected" until auth_ok, without sending or a timer', async () => {
    const server = new FakeHaServer();
    const { timers, active } = countingTimers();
    client = new HaClient({
      token: server.token,
      log: vi.fn(),
      createSocket: server.createSocket,
      timers,
    });
    const started = client.start();
    // The socket exists but HA has not authenticated it yet.
    await expect(client.call({ type: 'get_config' })).rejects.toThrow(NOT_CONNECTED_MESSAGE);
    expect(server.commands).toEqual([]);
    expect(active.size).toBe(0);
    await started;
    server.handlers.get_config = () => ({ ok: true });
    await expect(client.call({ type: 'get_config' })).resolves.toEqual({ ok: true });
  });

  it('rejects a call whose send throws and clears its timer', async () => {
    const server = new FakeHaServer();
    const { timers, active } = countingTimers();
    client = new HaClient({
      token: server.token,
      log: vi.fn(),
      createSocket: server.createSocket,
      timers,
    });
    await client.start();
    // The fake socket throws on send once closed, before its close event arrives.
    server.sockets[0]!.close();
    await expect(client.call({ type: 'get_config' })).rejects.toThrow('socket closed');
    expect([...active].length).toBe(0);
  });
});
