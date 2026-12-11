import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MQTT_TOPICS } from '../src/shared/api.js';
import { Actions } from '../src/io/actions.js';
import {
  MQTT_COMMANDS_OFF_LOG,
  MQTT_UNREACHABLE_LOG,
  connectBridge,
  findBroker,
  type CommandRunner,
  type MqttClientLike,
  type MqttConnectOptions,
} from '../src/io/mqtt.js';
import { Store } from '../src/io/store.js';
import { AVAILABLE_VIEW, UNAVAILABLE_VIEW } from './fakes/estimate-views.js';

type Listener = (...args: any[]) => void;

class FakeMqttClient implements MqttClientLike {
  private readonly listeners = new Map<string, Listener[]>();
  readonly published: { topic: string; message: string; retain: boolean }[] = [];
  readonly subscribed: string[] = [];

  on(event: string, listener: Listener): this {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return this;
  }
  publish(topic: string, message: string, options: { retain: boolean }) {
    this.published.push({ topic, message, retain: options.retain });
  }
  subscribe(topics: string[]) {
    this.subscribed.push(...topics);
  }
  end(_force?: boolean, _callback?: () => void) {}
  emit(event: string, ...args: unknown[]) {
    for (const listener of this.listeners.get(event) ?? []) listener(...args);
  }
  receive(topic: string, payload: string) {
    this.emit('message', topic, Buffer.from(payload));
  }
  last(topic: string): any {
    const entry = this.published.filter((item) => item.topic === topic).at(-1);
    return entry === undefined ? undefined : JSON.parse(entry.message);
  }
  count(topic: string) {
    return this.published.filter((item) => item.topic === topic).length;
  }
}

const BROKER = {
  host: 'core-mosquitto',
  port: 1883,
  ssl: false,
  username: 'addons',
  password: 'pw',
};
const CONTEXT = { currency: 'RON', hasLimit: true };
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hce-mqtt-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function setup(runCommand: CommandRunner = vi.fn(async () => [])) {
  const client = new FakeMqttClient();
  let options: MqttConnectOptions | undefined;
  let url = '';
  const log = vi.fn();
  const pending = connectBridge(
    (brokerUrl, connectOptions) => {
      url = brokerUrl;
      options = connectOptions;
      return client;
    },
    BROKER,
    log,
    runCommand,
  );
  client.emit('connect');
  const bridge = (await pending)!;
  return { client, bridge, log, url, options: options! };
}

/** Lets the async command handler finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('MQTT discovery and state (R25, R29)', () => {
  it('AC38: one device with unique IDs, the currency and the attributes topic', async () => {
    const { client, bridge, url, options } = await setup();
    expect(url).toBe('mqtt://core-mosquitto:1883');
    expect(options.will).toEqual({
      topic: MQTT_TOPICS.availability,
      payload: 'offline',
      qos: 1,
      retain: true,
    });
    expect(client.published[0]).toEqual({
      topic: MQTT_TOPICS.availability,
      message: 'online',
      retain: true,
    });
    expect(client.subscribed).toEqual([MQTT_TOPICS.haStatus, MQTT_TOPICS.commandWildcard]);

    await bridge.publish(AVAILABLE_VIEW, CONTEXT);
    const discovery = client.last(MQTT_TOPICS.discovery);
    expect(MQTT_TOPICS.discovery).toBe('homeassistant/device/heating_cost_estimate/config');
    expect(discovery.dev).toEqual({
      identifiers: ['heating_cost_estimate'],
      name: 'Heating cost estimate',
    });
    expect(discovery.o.name).toBeTruthy();
    const components = Object.values(discovery.cmps) as Record<string, any>[];
    expect(components).toHaveLength(7);
    expect(new Set(components.map((c) => c.unique_id)).size).toBe(7);
    expect(
      components.filter((c) => c.p === 'sensor').every((c) => c.unit_of_measurement === 'RON'),
    ).toBe(true);
    expect(discovery.cmps.projected.json_attributes_topic).toBe(MQTT_TOPICS.attributes);
    expect(discovery.cmps.over_limit.p).toBe('binary_sensor');
    expect(client.published.find((p) => p.topic === MQTT_TOPICS.discovery)?.retain).toBe(true);

    expect(client.last(MQTT_TOPICS.state)).toEqual({
      available: true,
      projected: 2308.82,
      projected_mild: 2100.5,
      projected_cold: 2500.25,
      cost_so_far: 594.86,
      setpoint_minus_change: -86.14,
      setpoint_plus_change: 86.14,
      over_limit: 'ON',
    });
    expect(client.last(MQTT_TOPICS.attributes)).toEqual(
      AVAILABLE_VIEW.available && AVAILABLE_VIEW.attributes,
    );
  });

  it('republishes discovery when HA comes online, not on other status payloads', async () => {
    const { client, bridge } = await setup();
    await bridge.publish(AVAILABLE_VIEW, CONTEXT);
    await bridge.publish(AVAILABLE_VIEW, CONTEXT);
    expect(client.count(MQTT_TOPICS.discovery)).toBe(1);
    client.receive(MQTT_TOPICS.haStatus, 'offline');
    expect(client.count(MQTT_TOPICS.discovery)).toBe(1);
    client.receive(MQTT_TOPICS.haStatus, 'online');
    expect(client.count(MQTT_TOPICS.discovery)).toBe(2);
  });

  it('AC33: removing the limit removes the binary sensor component', async () => {
    const { client, bridge } = await setup();
    await bridge.publish(AVAILABLE_VIEW, CONTEXT);
    await bridge.publish(
      { ...AVAILABLE_VIEW, overLimit: null },
      { currency: 'RON', hasLimit: false },
    );
    expect(client.last(MQTT_TOPICS.discovery).cmps.over_limit).toEqual({ p: 'binary_sensor' });
    expect(client.last(MQTT_TOPICS.state).over_limit).toBeUndefined();
  });

  it('marks the sensors unavailable with the reason', async () => {
    const { client, bridge } = await setup();
    await bridge.publish(UNAVAILABLE_VIEW, CONTEXT);
    expect(client.last(MQTT_TOPICS.state)).toEqual({ available: false, reason: 'no_bills' });
    expect(client.last(MQTT_TOPICS.attributes).reason).toBe('no_bills');
  });
});

describe('MQTT client errors and shutdown (R30)', () => {
  it('logs one error line per lost connection, none before the first connection', async () => {
    const { client, log } = await setup();
    log.mockClear();
    for (let i = 0; i < 3; i++) client.emit('error', new Error('connect ECONNREFUSED'));
    expect(log.mock.calls).toEqual([['MQTT error: connect ECONNREFUSED']]);
    client.emit('connect');
    client.emit('error', new Error('again'));
    expect(log).toHaveBeenCalledTimes(2);
  });

  it('close publishes offline, retained, and ends the client', async () => {
    const { client, bridge } = await setup();
    const end = vi
      .spyOn(client, 'end')
      .mockImplementation((_force?: boolean, callback?: () => void) => callback?.());
    await bridge.close();
    expect(client.published.at(-1)).toEqual({
      topic: MQTT_TOPICS.availability,
      message: 'offline',
      retain: true,
    });
    expect(end).toHaveBeenCalledWith(false, expect.any(Function));
  });

  it('close forces the client shut when the broker does not answer', async () => {
    const { client, bridge } = await setup();
    const end = vi.spyOn(client, 'end');
    await bridge.close(10);
    expect(end).toHaveBeenLastCalledWith(true);
  });
});

describe('discovery templates (R23, AC29)', () => {
  it('gives None while unavailable and shows 2 decimals', async () => {
    const { client, bridge } = await setup();
    await bridge.publish(AVAILABLE_VIEW, CONTEXT);
    const { cmps } = client.last(MQTT_TOPICS.discovery);
    expect(cmps.projected.value_template).toBe(
      '{{ value_json.projected if value_json.available else None }}',
    );
    expect(cmps.over_limit.value_template).toBe(
      '{{ value_json.over_limit if value_json.available else None }}',
    );
    for (const key of [
      'projected',
      'projected_mild',
      'projected_cold',
      'cost_so_far',
      'setpoint_minus_change',
      'setpoint_plus_change',
    ]) {
      expect(cmps[key].suggested_display_precision).toBe(2);
    }
    expect(cmps.over_limit.suggested_display_precision).toBeUndefined();
  });
});

describe('MQTT commands (R5, R32)', () => {
  async function withStore() {
    const store = await Store.open(dir, { log: vi.fn() });
    const onChange = vi.fn();
    const actions = new Actions({ store, onChange, knownEntities: async () => null });
    const harness = await setup((name, payload) => actions.runCommand(name, payload));
    /** Lets the handlers queue their changes, then waits until the store has written them all. */
    const drain = async () => {
      await settle();
      await store.update((data) => data);
    };
    return { ...harness, store, onChange, drain };
  }

  it('AC7: add_bill with estimated yes adds an estimated bill', async () => {
    const { client, store, onChange, drain } = await withStore();
    client.receive(
      MQTT_TOPICS.command('add_bill'),
      JSON.stringify({ start: '2026-11-01', end: '2026-11-30', amount: 1388, estimated: true }),
    );
    await drain();
    expect(store.data.bills).toEqual([
      {
        id: '2026-11-01',
        start: '2026-11-01',
        end: '2026-11-30',
        amount: 1388,
        estimated: true,
        actualAmount: null,
      },
    ]);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('AC41: an overlapping bill changes nothing and the log names the overlap', async () => {
    const { client, store, log, onChange, drain } = await withStore();
    client.receive(
      MQTT_TOPICS.command('add_bill'),
      JSON.stringify({ start: '2026-11-01', end: '2026-11-30', amount: 1388 }),
    );
    await drain();
    const before = store.data;
    client.receive(
      MQTT_TOPICS.command('add_bill'),
      JSON.stringify({ start: '2026-11-15', end: '2026-11-20', amount: 100 }),
    );
    await drain();
    expect(store.data).toBe(before);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(log.mock.calls.at(-1)?.[0]).toMatch(/add_bill rejected: overlap/);
  });

  it('rejects unknown commands, bad JSON, bad dates and amounts with a logged reason', async () => {
    const { client, store, log, drain } = await withStore();
    client.receive(`${'heating_cost_estimate'}/cmd/drop_tables`, '{}');
    client.receive(MQTT_TOPICS.command('add_bill'), 'not json');
    client.receive(
      MQTT_TOPICS.command('add_bill'),
      JSON.stringify({ start: '2026-11-31', end: '2026-12-01', amount: 0 }),
    );
    client.receive(MQTT_TOPICS.command('delete_bill'), JSON.stringify({ id: '2020-01-01' }));
    await drain();
    expect(store.data.bills).toEqual([]);
    const lines = log.mock.calls.map(([line]) => String(line));
    expect(lines).toContain('MQTT command rejected: unknown command "drop_tables".');
    expect(lines.some((line) => line.includes('not valid JSON'))).toBe(true);
    expect(lines.some((line) => line.includes('invalid_date (start)'))).toBe(true);
    expect(lines.some((line) => line.includes('delete_bill rejected: not_found'))).toBe(true);
  });

  it('runs the price change and override commands', async () => {
    const { client, store, drain } = await withStore();
    client.receive(
      MQTT_TOPICS.command('add_bill'),
      JSON.stringify({ start: '2026-11-01', end: '2026-11-30', amount: 1388 }),
    );
    client.receive(
      MQTT_TOPICS.command('add_price_change'),
      JSON.stringify({ date: '2026-11-16', percent: 10 }),
    );
    client.receive(MQTT_TOPICS.command('set_override'), JSON.stringify({ end: '2027-01-15' }));
    await drain();
    expect(store.data.priceChanges).toHaveLength(1);
    expect(store.data.override).toBe('2027-01-15');
    client.receive(
      MQTT_TOPICS.command('delete_price_change'),
      JSON.stringify({ id: '2026-11-16' }),
    );
    client.receive(
      MQTT_TOPICS.command('edit_bill'),
      JSON.stringify({ id: '2026-11-01', start: '2026-11-01', end: '2026-11-30', amount: 1400 }),
    );
    await drain();
    expect(store.data.priceChanges).toEqual([]);
    expect(store.data.bills[0]?.amount).toBe(1400);
  });
});

describe('broker lookup (R30)', () => {
  it('turns MQTT off with one log line when the broker does not accept the connection', async () => {
    const client = new FakeMqttClient();
    const end = vi.spyOn(client, 'end');
    const log = vi.fn();
    const pending = connectBridge(() => client, BROKER, log, vi.fn(), 10);
    // The client retries every second and reports each refused connection.
    for (let i = 0; i < 3; i++) client.emit('error', new Error('connect ECONNREFUSED'));
    const bridge = await pending;
    expect(bridge).toBeNull();
    expect(end).toHaveBeenCalledTimes(1);
    expect(log.mock.calls).toEqual([[MQTT_UNREACHABLE_LOG]]);
  });

  it('returns the broker from the Supervisor', async () => {
    const fetch = vi.fn(async () =>
      Response.json({
        result: 'ok',
        data: { host: 'core-mosquitto', port: 1883, ssl: false, username: 'u', password: 'p' },
      }),
    );
    const log = vi.fn();
    expect(await findBroker(fetch, 'token', log)).toEqual({
      host: 'core-mosquitto',
      port: 1883,
      ssl: false,
      username: 'u',
      password: 'p',
    });
    expect(fetch.mock.calls[0]).toEqual([
      'http://supervisor/services/mqtt',
      { headers: { Authorization: 'Bearer token' }, signal: expect.any(AbortSignal) },
    ]);
    expect(log).not.toHaveBeenCalled();
  });

  it('treats a broker with a port that is not a number as no broker, with the one log line', async () => {
    for (const port of ['abc', 0, 70000, null]) {
      const fetch = vi.fn(async () => Response.json({ data: { host: 'core-mosquitto', port } }));
      const log = vi.fn();
      expect(await findBroker(fetch, 'token', log)).toBeNull();
      expect(log.mock.calls).toEqual([[MQTT_COMMANDS_OFF_LOG]]);
    }
    const fetch = vi.fn(async () => Response.json({ data: { host: 'h', port: '1883' } }));
    expect((await findBroker(fetch, 'token', vi.fn()))?.port).toBe(1883);
  });

  it('falls back to REST when creating the client throws', async () => {
    const log = vi.fn();
    const bridge = await connectBridge(
      () => {
        throw new TypeError('Invalid URL');
      },
      BROKER,
      log,
      vi.fn(),
    );
    expect(bridge).toBeNull();
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]?.[0])).toContain(MQTT_UNREACHABLE_LOG);
  });

  it('AC39: logs one line that MQTT commands are off when there is no broker', async () => {
    for (const fetch of [
      vi.fn(async () => new Response('{"result":"error"}', { status: 400 })),
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    ]) {
      const log = vi.fn();
      expect(await findBroker(fetch, 'token', log)).toBeNull();
      expect(log.mock.calls).toEqual([[MQTT_COMMANDS_OFF_LOG]]);
    }
  });
});
