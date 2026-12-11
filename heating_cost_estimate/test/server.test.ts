import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type EstimateView, type Settings } from '../src/shared/api.js';
import { backtests } from '../src/core/backtest.js';
import { exportBillsCsv } from '../src/core/csv.js';
import { Actions } from '../src/io/actions.js';
import { Store } from '../src/io/store.js';
import {
  INGRESS_ADDRESS,
  MAX_BODY_BYTES,
  MAX_DISCARD_BYTES,
  clientAddress,
  createHttpServer,
  stateResponse,
} from '../src/server.js';

const TODAY = '2026-12-16';
const ESTIMATE: EstimateView = {
  available: false,
  reason: 'no_bills',
  lastCalculated: '2026-12-16T00:05:00+02:00',
};
const SETTINGS: Settings = {
  ...DEFAULT_SETTINGS,
  outdoorSensor: 'sensor.outdoor',
  thermostats: ['climate.living'],
  schedule: [{ start: '00:00', end: '24:00', setpointC: 21 }],
};

let dir: string;
let server: Server | null = null;
let store: Store;
let onChange: ReturnType<typeof vi.fn<() => void>>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hce-server-'));
  await mkdir(join(dir, 'public'));
  await mkdir(join(dir, 'web/ui'), { recursive: true });
  await writeFile(join(dir, 'public/index.html'), '<!doctype html><title>x</title>');
  await writeFile(join(dir, 'public/style.css'), 'body{}');
  await writeFile(join(dir, 'web/ui/app.js'), 'export {};');
  await writeFile(join(dir, 'secret.txt'), 'secret');
  store = await Store.open(join(dir, 'data'), { log: vi.fn() });
  onChange = vi.fn<() => void>();
});

afterEach(async () => {
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(null)));
  server = null;
  await rm(dir, { recursive: true, force: true });
});

/** R46: what the calculator would hand the server after a run. */
const BILL_ESTIMATES = [{ id: '2026-11-01', value: 1755, errorPct: 9.7, model: 'fit' as const }];

async function start(allowedAddresses: string[] = ['127.0.0.1'], host?: string): Promise<string> {
  const actions = new Actions({
    store,
    onChange,
    knownEntities: async () => new Set(['sensor.outdoor', 'sensor.room', 'climate.living']),
  });
  server = createHttpServer({
    actions,
    state: () =>
      stateResponse({
        data: store.data,
        unitSystem: 'metric',
        currency: 'RON',
        today: TODAY,
        estimate: ESTIMATE,
        mqttAvailable: false,
      }),
    entities: async () => ({ sensors: [], climates: [] }),
    backtests: () => backtests(store.data.bills, store.data.projections),
    billEstimates: () => BILL_ESTIMATES,
    exportCsv: () => exportBillsCsv(store.data.bills),
    publicDir: join(dir, 'public'),
    webDir: join(dir, 'web'),
    allowedAddresses,
    log: vi.fn(),
  });
  await new Promise<void>((resolve) =>
    host === undefined ? server!.listen(0, resolve) : server!.listen(0, host, resolve),
  );
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

/** A request with a raw path that fetch would normalize. */
function rawGet(base: string, path: string): Promise<number> {
  const url = new URL(base);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: url.hostname, port: url.port, path, method: 'GET' }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end();
  });
}

describe('ingress only (R31)', () => {
  it('answers 403 to any address other than 172.30.32.2', async () => {
    const base = await start(['172.30.32.2']);
    expect((await fetch(`${base}/api/state`)).status).toBe(403);
    expect((await fetch(`${base}/`)).status).toBe(403);
  });

  it('accepts the ingress address with or without the IPv4-mapped prefix', () => {
    expect(clientAddress('::ffff:172.30.32.2')).toBe(INGRESS_ADDRESS);
    expect(clientAddress('172.30.32.2')).toBe(INGRESS_ADDRESS);
    expect(clientAddress('::ffff:10.0.0.1')).toBe('10.0.0.1');
    expect(clientAddress(undefined)).toBe('');
  });

  it('accepts an allowed IPv4 client on a dual-stack listener, as in the container', async () => {
    const base = await start(['127.0.0.1'], '::');
    expect((await fetch(base)).status).toBe(200);
  });
});

describe('bills API (R5, R7)', () => {
  it('AC6: add, edit, then delete a bill; a new bill is not estimated', async () => {
    const base = await start();
    const added = await fetch(
      `${base}/api/bills`,
      json('POST', { start: '2026-11-01', end: '2026-11-30', amount: 1388 }),
    );
    expect(added.status).toBe(201);
    expect((await added.json()) as any).toEqual({
      id: '2026-11-01',
      start: '2026-11-01',
      end: '2026-11-30',
      amount: 1388,
      estimated: false,
      actualAmount: null,
    });
    expect(((await (await fetch(`${base}/api/state`)).json()) as any).bills).toHaveLength(1);

    const edited = await fetch(
      `${base}/api/bills/2026-11-01`,
      json('PUT', { start: '2026-11-01', end: '2026-11-30', amount: 1400 }),
    );
    expect(edited.status).toBe(200);
    expect(((await (await fetch(`${base}/api/state`)).json()) as any).bills[0].amount).toBe(1400);

    expect((await fetch(`${base}/api/bills/2026-11-01`, { method: 'DELETE' })).status).toBe(204);
    expect(((await (await fetch(`${base}/api/state`)).json()) as any).bills).toEqual([]);
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it('AC9: rejects overlap, end before start and amount 0 with codes; accepts 5–31 Dec', async () => {
    const base = await start();
    await fetch(
      `${base}/api/bills`,
      json('POST', { start: '2026-11-01', end: '2026-11-30', amount: 1388 }),
    );
    const cases: [unknown, string][] = [
      [{ start: '2026-11-15', end: '2026-11-20', amount: 100 }, 'overlap'],
      [{ start: '2026-12-05', end: '2026-12-01', amount: 100 }, 'end_before_start'],
      [{ start: '2026-12-05', end: '2026-12-31', amount: 0 }, 'amount_not_positive'],
    ];
    for (const [body, code] of cases) {
      const response = await fetch(`${base}/api/bills`, json('POST', body));
      expect(response.status).toBe(400);
      expect(
        ((await response.json()) as any).errors.map((error: { code: string }) => error.code),
      ).toEqual([code]);
    }
    expect(
      (
        await fetch(
          `${base}/api/bills`,
          json('POST', { start: '2026-12-05', end: '2026-12-31', amount: 900 }),
        )
      ).status,
    ).toBe(201);
  });

  it('answers 404 for an unknown bill and 400 with field codes for a body that is not JSON', async () => {
    const base = await start();
    const missing = await fetch(
      `${base}/api/bills/2020-01-01`,
      json('PUT', { start: '2020-01-01', end: '2020-01-31', amount: 1 }),
    );
    expect(missing.status).toBe(404);
    expect((await missing.json()) as any).toEqual({ errors: [{ code: 'not_found' }] });
    const broken = await fetch(`${base}/api/bills`, json('POST', undefined));
    expect(broken.status).toBe(400);
    const notJson = await fetch(`${base}/api/bills`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: '{oops',
    });
    expect(notJson.status).toBe(400);
    expect(broken.status).toBe(400);
    expect(((await broken.json()) as any).errors[0]).toEqual({ code: 'required', field: 'start' });
  });
});

describe('prefill and override (R6, R17)', () => {
  it('AC8: a last bill ending 30 Nov prefills 1–31 Dec', async () => {
    await store.update((data) => ({
      ...data,
      bills: [
        {
          id: '2026-11-01',
          start: '2026-11-01',
          end: '2026-11-30',
          amount: 1,
          estimated: false,
          actualAmount: null,
        },
      ],
    }));
    const base = await start();
    expect(((await (await fetch(`${base}/api/state`)).json()) as any).prefill).toEqual({
      start: '2026-12-01',
      end: '2026-12-31',
    });
  });

  it('AC8b: an irregular bill ending 14 Dec prefills 15–31 Dec; with an override 15 Dec – 20 Jan', async () => {
    await store.update((data) => ({
      ...data,
      bills: [
        {
          id: '2026-11-15',
          start: '2026-11-15',
          end: '2026-12-14',
          amount: 1,
          estimated: false,
          actualAmount: null,
        },
      ],
    }));
    const base = await start();
    expect(((await (await fetch(`${base}/api/state`)).json()) as any).prefill).toEqual({
      start: '2026-12-15',
      end: '2026-12-31',
    });
    const response = await fetch(`${base}/api/override`, json('PUT', { end: '2027-01-20' }));
    expect(response.status).toBe(200);
    const state = (await response.json()) as any;
    expect(state.override).toBe('2027-01-20');
    expect(state.prefill).toEqual({ start: '2026-12-15', end: '2027-01-20' });

    const early = await fetch(`${base}/api/override`, json('PUT', { end: '2026-12-01' }));
    expect(early.status).toBe(400);
    expect(((await early.json()) as any).errors).toEqual([{ code: 'out_of_range', field: 'end' }]);
    const cleared = await fetch(`${base}/api/override`, json('PUT', { end: null }));
    expect(((await cleared.json()) as any).prefill.end).toBe('2026-12-31');
  });

  it('gives no prefill without bills', async () => {
    const base = await start();
    expect(((await (await fetch(`${base}/api/state`)).json()) as any).prefill).toBeNull();
  });
});

describe('settings (R2, AC2)', () => {
  it('saves a changed normals window and asks for a recalculation', async () => {
    const base = await start();
    const response = await fetch(
      `${base}/api/settings`,
      json('PUT', { ...SETTINGS, normalsYears: 5 }),
    );
    expect(response.status).toBe(200);
    expect(store.data.settings.normalsYears).toBe(5);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('rejects unknown entities, values out of range and a bad schedule', async () => {
    const base = await start();
    const response = await fetch(
      `${base}/api/settings`,
      json('PUT', {
        ...SETTINGS,
        outdoorSensor: 'sensor.gone',
        cycleStartDay: 29,
        nonHeatingSharePct: 'x',
        schedule: [{ start: '06:00', end: '22:00', setpointC: 21 }],
      }),
    );
    expect(response.status).toBe(400);
    expect(((await response.json()) as any).errors).toEqual([
      { code: 'unknown_entity', field: 'outdoorSensor' },
      { code: 'schedule_invalid', field: 'schedule' },
      { code: 'out_of_range', field: 'cycleStartDay' },
      { code: 'invalid_number', field: 'nonHeatingSharePct' },
    ]);
    expect(store.data.settings).toEqual(DEFAULT_SETTINGS);
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('price changes, CSV and back-tests (R8, R33, R34, R37)', () => {
  it('adds and deletes a price change', async () => {
    const base = await start();
    const added = await fetch(
      `${base}/api/price-changes`,
      json('POST', { date: '2026-11-16', percent: 10 }),
    );
    expect(added.status).toBe(201);
    const duplicate = await fetch(
      `${base}/api/price-changes`,
      json('POST', { date: '2026-11-16', percent: 5 }),
    );
    expect(((await duplicate.json()) as any).errors).toEqual([
      { code: 'duplicate', field: 'date' },
    ]);
    expect((await fetch(`${base}/api/price-changes/2026-11-16`, { method: 'DELETE' })).status).toBe(
      204,
    );
    expect((await fetch(`${base}/api/price-changes/2026-11-16`, { method: 'DELETE' })).status).toBe(
      404,
    );
  });

  it('imports CSV, lists failed lines, and exports as an attachment', async () => {
    const base = await start();
    const bad = await fetch(`${base}/api/bills/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/csv' },
      body: 'start,end,amount,estimated\n2026-11-01,2026-11-30,100,no\n2026-11-15,2026-12-15,-5,no\n',
    });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as any).errors.map((error: { line: number }) => error.line)).toEqual(
      [2, 3, 3],
    );
    expect(store.data.bills).toEqual([]);

    const csv =
      'start,end,amount,estimated\n2026-11-01,2026-11-30,100,no\n2026-12-01,2026-12-31,200.5,yes\n';
    const good = await fetch(`${base}/api/bills/import`, { method: 'POST', body: csv });
    expect((await good.json()) as any).toEqual({ imported: 2 });

    const exported = await fetch(`${base}/api/bills/export`);
    expect(exported.headers.get('content-type')).toContain('text/csv');
    expect(exported.headers.get('content-disposition')).toContain('attachment');
    // A file in the pre-0.3.0 format imports; the export adds the actual_amount column.
    expect(await exported.text()).toBe(
      'start,end,amount,estimated,actual_amount\n2026-11-01,2026-11-30,100,no,\n2026-12-01,2026-12-31,200.5,yes,\n',
    );
  });

  it('R46: serves the walk-forward estimates', async () => {
    const base = await start();
    const response = await fetch(`${base}/api/bill-estimates`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(BILL_ESTIMATES);
  });

  it('serves the back-tests', async () => {
    const base = await start();
    expect((await (await fetch(`${base}/api/backtests`)).json()) as any).toEqual([]);
  });

  it('answers 404 with a code for an unknown API path', async () => {
    const base = await start();
    const response = await fetch(`${base}/api/nothing`);
    expect(response.status).toBe(404);
    expect((await response.json()) as any).toEqual({ errors: [{ code: 'not_found' }] });
  });
});

/** A POST with a raw body written in chunks, without Content-Length. */
function chunkedPost(
  base: string,
  path: string,
  chunks: number,
  chunkBytes: number,
): Promise<{ status: number; connection: string | undefined; body: string }> {
  const url = new URL(base);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: url.hostname,
        port: url.port,
        path,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' },
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => {
          answered = true;
          resolve({ status: res.statusCode ?? 0, connection: res.headers.connection, body });
        });
      },
    );
    let answered = false;
    // Writing on after the server answered and closed fails with EPIPE; only the answer counts.
    req.on('error', (error) => {
      if (!answered) reject(error);
    });
    const chunk = Buffer.alloc(chunkBytes, 0x20);
    let sent = 0;
    const write = () => {
      while (sent < chunks) {
        sent++;
        if (!req.write(chunk)) return void req.once('drain', write);
      }
      req.end();
    };
    write();
  });
}

describe('request bodies', () => {
  it('answers 413 to a body over 1 MiB by its Content-Length, before reading it', async () => {
    const base = await start();
    const response = await fetch(`${base}/api/bills`, {
      ...json('POST'),
      body: ' '.repeat(MAX_BODY_BYTES + 1),
    });
    expect(response.status).toBe(413);
    expect(response.headers.get('connection')).toBe('close');
    expect((await response.json()) as any).toEqual({ errors: [] });
    expect(store.data.bills).toEqual([]);
  });

  it('answers 413 to a chunked body that grows over 1 MiB while it is read', async () => {
    const base = await start();
    const result = await chunkedPost(base, '/api/bills', 32, 64 * 1024);
    expect(result.status).toBe(413);
    expect(result.connection).toBe('close');
    expect(JSON.parse(result.body)).toEqual({ errors: [] });
    // The server still answers afterwards.
    expect((await fetch(`${base}/api/state`)).status).toBe(200);
  });

  it('answers 413 at once to a Content-Length far over the limit, without waiting for the body', async () => {
    const base = await start();
    const url = new URL(base);
    const status = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        {
          host: url.hostname,
          port: url.port,
          path: '/api/bills',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': String(MAX_BODY_BYTES + MAX_DISCARD_BYTES + 1),
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
          req.destroy();
        },
      );
      req.on('error', reject);
      req.write('{"start":');
    });
    expect(status).toBe(413);
  });

  it('answers 415 to a JSON route without a JSON Content-Type, and to CSV as JSON', async () => {
    const base = await start();
    const body = JSON.stringify({ start: '2026-11-01', end: '2026-11-30', amount: 1388 });
    for (const headers of [{}, { 'Content-Type': 'text/plain' }, { 'Content-Type': 'text/csv' }]) {
      const response = await fetch(`${base}/api/bills`, { method: 'POST', headers, body });
      expect(response.status).toBe(415);
    }
    const settings = await fetch(`${base}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'a=1',
    });
    expect(settings.status).toBe(415);
    const csv = await fetch(`${base}/api/bills/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'start,end,amount,estimated\n',
    });
    expect(csv.status).toBe(415);
    expect(store.data.bills).toEqual([]);
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('static files', () => {
  it('serves index.html, page files and the compiled UI as an ES module', async () => {
    const base = await start();
    const index = await fetch(`${base}/`);
    expect(index.headers.get('content-type')).toContain('text/html');
    expect(await index.text()).toContain('<title>');
    expect((await fetch(`${base}/style.css`)).headers.get('content-type')).toContain('text/css');
    const app = await fetch(`${base}/web/ui/app.js`);
    expect(app.headers.get('content-type')).toContain('text/javascript');
    expect((await fetch(`${base}/missing.js`)).status).toBe(404);
  });

  it('does not leave its folders', async () => {
    const base = await start();
    for (const path of [
      '/..%2fsecret.txt',
      '/web/..%2f..%2fsecret.txt',
      '/%2e%2e/secret.txt',
      '/web/%2e%2e/%2e%2e/secret.txt',
      '/%E0%A4%A',
    ]) {
      expect(await rawGet(base, path)).toBe(404);
    }
  });
});
