import { afterEach, describe, expect, it, vi } from 'vitest';
import { HaClient, HA_STARTED_EVENT } from '../src/io/ha.js';
import {
  REPUBLISH_MAX_MS,
  REPUBLISH_RETRY_MS,
  RestPublisher,
  republishOnHaRestart,
} from '../src/io/rest-publisher.js';
import { AVAILABLE_VIEW, UNAVAILABLE_VIEW } from './fakes/estimate-views.js';
import { FakeHaServer, waitFor } from './fakes/ha-server.js';

const BASE = 'http://supervisor/core/api';

function fakeCore(status: number | (() => number) = 200) {
  const calls: {
    method: string;
    entityId: string;
    body: any;
    auth: string;
    signal: AbortSignal | null;
    at: number;
  }[] = [];
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const headers = init?.headers as Record<string, string>;
    calls.push({
      method: init?.method ?? 'GET',
      entityId: url.slice(`${BASE}/states/`.length),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      auth: headers.Authorization ?? '',
      signal: init?.signal ?? null,
      at: Date.now(),
    });
    return new Response('{}', { status: typeof status === 'number' ? status : status() });
  });
  return { fetch, calls };
}

let ha: HaClient | null = null;
afterEach(() => {
  ha?.stop();
  ha = null;
});

describe('REST publisher without MQTT (R29)', () => {
  it('posts the six sensors with values, unit, names and the R24 attributes', async () => {
    const core = fakeCore();
    const publisher = new RestPublisher({ fetch: core.fetch, token: 't', log: vi.fn() });
    await publisher.publish(AVAILABLE_VIEW, { currency: 'RON', hasLimit: true });
    const posts = core.calls.filter((call) => call.method === 'POST');
    expect(posts.map((call) => call.entityId)).toEqual([
      'sensor.heating_cost_estimate_projected',
      'sensor.heating_cost_estimate_projected_mild',
      'sensor.heating_cost_estimate_projected_cold',
      'sensor.heating_cost_estimate_cost_so_far',
      'sensor.heating_cost_estimate_setpoint_minus_change',
      'sensor.heating_cost_estimate_setpoint_plus_change',
      'binary_sensor.heating_cost_estimate_over_limit',
    ]);
    expect(posts[0]?.auth).toBe('Bearer t');
    expect(posts[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(posts[0]?.body.state).toBe('2308.82');
    // AC29: 2 decimals, also for values that end in 0.
    expect(posts[1]?.body.state).toBe('2100.50');
    expect(posts[0]?.body.attributes).toMatchObject({
      unit_of_measurement: 'RON',
      friendly_name: 'Projected cost',
      cycle_start: '2026-12-01',
      measured_days: 8,
      model: 'share',
      status: 'ok',
    });
    expect(posts[1]?.body.attributes.cycle_start).toBeUndefined();
    expect(posts[6]?.body.state).toBe('on');
  });

  it('publishes unavailable sensors with the reason', async () => {
    const core = fakeCore();
    const publisher = new RestPublisher({ fetch: core.fetch, token: 't', log: vi.fn() });
    await publisher.publish(UNAVAILABLE_VIEW, { currency: 'RON', hasLimit: true });
    for (const call of core.calls) {
      expect(call.body.state).toBe('unavailable');
      expect(call.body.attributes.reason).toBe('no_bills');
    }
  });

  it('AC33: deletes the binary sensor when the limit is removed, once', async () => {
    const core = fakeCore();
    const publisher = new RestPublisher({ fetch: core.fetch, token: 't', log: vi.fn() });
    await publisher.publish(AVAILABLE_VIEW, { currency: 'RON', hasLimit: true });
    const noLimit = { ...AVAILABLE_VIEW, overLimit: null };
    await publisher.publish(noLimit, { currency: 'RON', hasLimit: false });
    await publisher.publish(noLimit, { currency: 'RON', hasLimit: false });
    const deletes = core.calls.filter((call) => call.method === 'DELETE');
    expect(deletes.map((call) => call.entityId)).toEqual([
      'binary_sensor.heating_cost_estimate_over_limit',
    ]);
  });

  it('logs failed requests', async () => {
    const core = fakeCore(500);
    const log = vi.fn();
    await new RestPublisher({ fetch: core.fetch, token: 't', log }).publish(AVAILABLE_VIEW, {
      currency: 'RON',
      hasLimit: false,
    });
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]?.[0])).toContain('projected');
  });

  it('publishes again after a WebSocket reconnect and on homeassistant_started', async () => {
    const server = new FakeHaServer();
    ha = new HaClient({
      token: server.token,
      log: vi.fn(),
      createSocket: server.createSocket,
      reconnectDelayMs: 0,
    });
    await ha.start();
    const core = fakeCore();
    const publisher = new RestPublisher({ fetch: core.fetch, token: 't', log: vi.fn() });
    await republishOnHaRestart(ha, publisher);
    await publisher.publish(AVAILABLE_VIEW, { currency: 'RON', hasLimit: false });
    const postsOf = () => core.calls.filter((call) => call.entityId.endsWith('_projected')).length;
    expect(postsOf()).toBe(1);

    server.restart();
    await waitFor(() => postsOf() === 2);
    server.fireEvent(HA_STARTED_EVENT);
    await waitFor(() => postsOf() === 3);
  });
});

describe('republish after an HA restart (R29)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('retries every 10 s until every post succeeds', async () => {
    vi.useFakeTimers();
    let failing = true;
    const core = fakeCore(() => (failing ? 502 : 200));
    const publisher = new RestPublisher({ fetch: core.fetch, token: 't', log: vi.fn() });
    await publisher.publish(AVAILABLE_VIEW, { currency: 'RON', hasLimit: false });
    const projected = () => core.calls.filter((call) => call.entityId.endsWith('_projected'));
    const start = Date.now();

    const done = publisher.republish();
    // A second trigger (homeassistant_started) joins the running retry loop.
    void publisher.republish();
    await vi.advanceTimersByTimeAsync(2 * REPUBLISH_RETRY_MS);
    failing = false;
    await vi.advanceTimersByTimeAsync(REPUBLISH_RETRY_MS);
    await done;
    const attempts = projected().slice(1);
    expect(attempts.map((call) => call.at - start)).toEqual([
      0,
      REPUBLISH_RETRY_MS,
      2 * REPUBLISH_RETRY_MS,
      3 * REPUBLISH_RETRY_MS,
    ]);
    await vi.advanceTimersByTimeAsync(REPUBLISH_MAX_MS);
    expect(projected()).toHaveLength(5);
  });

  it('gives up after 3 minutes with one log line for the failure and one for giving up', async () => {
    vi.useFakeTimers();
    const core = fakeCore(502);
    const log = vi.fn();
    const publisher = new RestPublisher({ fetch: core.fetch, token: 't', log });
    await publisher.publish(AVAILABLE_VIEW, { currency: 'RON', hasLimit: false });
    log.mockClear();
    const start = Date.now();
    const done = publisher.republish();
    await vi.advanceTimersByTimeAsync(2 * REPUBLISH_MAX_MS);
    await done;
    const attempts = core.calls.filter((call) => call.entityId.endsWith('_projected')).slice(1);
    expect(attempts.at(-1)!.at - start).toBeLessThanOrEqual(REPUBLISH_MAX_MS);
    expect(attempts).toHaveLength(REPUBLISH_MAX_MS / REPUBLISH_RETRY_MS + 1);
    expect(log).toHaveBeenCalledTimes(2);
    expect(String(log.mock.calls[1]?.[0])).toContain('giving up');
  });
});
