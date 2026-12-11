/**
 * Start-up: opens the store and brings up the web page first, then connects Home Assistant,
 * MQTT or REST, the calculator and the scheduler in the background. The add-on often starts
 * before HA Core, so a slow or absent HA never stops the web page or the process.
 */
import { connect } from 'mqtt';
import type { Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import type { EstimateView, UnitSystem } from './shared/api.js';
import { backtests } from './core/backtest.js';
import { exportBillsCsv } from './core/csv.js';
import { localDate } from './core/dates.js';
import type { LogFn } from './core/types.js';
import { Actions } from './io/actions.js';
import { Calculator } from './io/calculate.js';
import { HaClient, type HaConfig } from './io/ha.js';
import { connectBridge, findBroker, type MqttBridge, type MqttClientLike } from './io/mqtt.js';
import { RestPublisher, republishOnHaRestart, type SensorPublisher } from './io/rest-publisher.js';
import { Store, dataDir, type StoreData } from './io/store.js';
import { Scheduler } from './scheduler.js';
import { DEFAULT_PORT, createHttpServer, stateResponse } from './server.js';

/** Environment variables set by the Supervisor, and PORT for local runs. */
const TOKEN_ENV = 'SUPERVISOR_TOKEN';
const PORT_ENV = 'PORT';
/** Wait before a failed start-up step is tried again. */
const START_RETRY_MS = 10_000;
/** Longest a shutdown may take before the process exits anyway. */
const SHUTDOWN_TIMEOUT_MS = 10_000;
/** What the web page shows until HA has answered: metric, no currency, dates in UTC. */
const PLACEHOLDER_UNIT_SYSTEM: UnitSystem = 'metric';
const PLACEHOLDER_CURRENCY = '';
const PLACEHOLDER_TIME_ZONE = 'UTC';
const MS_PER_SECOND = 1000;

const log: LogFn = (message) => console.log(`${new Date().toISOString()} ${message}`);

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The estimate shown until the first calculation has finished. */
function pendingView(data: Readonly<StoreData>): EstimateView {
  const reason =
    data.bills.length === 0
      ? 'no_bills'
      : data.settings.schedule.length === 0
        ? 'not_configured'
        : 'no_outdoor_data';
  return { available: false, reason, lastCalculated: new Date().toISOString() };
}

/** Runs a start-up step until it succeeds, logging each failure. */
async function retry<T>(what: string, step: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      return await step();
    } catch (error) {
      log(`${what} failed (${String(error)}); next try in ${START_RETRY_MS / MS_PER_SECOND} s.`);
      await sleep(START_RETRY_MS);
    }
  }
}

export async function main(): Promise<void> {
  const token = process.env[TOKEN_ENV] ?? '';
  if (token === '') log(`${TOKEN_ENV} is not set; Home Assistant will refuse the connection.`);

  let store: Store | null = null;
  let server: Server | null = null;
  let config: HaConfig | null = null;
  let bridge: MqttBridge | null = null;
  let calculator: Calculator | null = null;
  let scheduler: Scheduler | null = null;
  let shuttingDown = false;
  const ha = new HaClient({ token, log });

  // First, so a stop during start-up still closes everything that is open.
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    log(`${signal} received; stopping.`);
    setTimeout(() => {
      log('Stopping took too long; exiting now.');
      process.exit(0);
    }, SHUTDOWN_TIMEOUT_MS).unref();
    try {
      scheduler?.stop();
      await bridge?.close();
      const open = server;
      if (open !== null) await new Promise<void>((resolve) => open.close(() => resolve()));
      await store?.flush();
    } catch (error) {
      log(`Stopping failed: ${String(error)}`);
    }
    ha.stop();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  const opened = await Store.open(dataDir(), { log });
  store = opened;

  const actions = new Actions({
    store: opened,
    onChange: () => scheduler?.requestRecalculation(),
    knownEntities: async () => {
      try {
        return await ha.configurableEntities();
      } catch {
        return null;
      }
    },
  });
  server = createHttpServer({
    actions,
    state: () =>
      stateResponse({
        data: opened.data,
        unitSystem: config?.unitSystem ?? PLACEHOLDER_UNIT_SYSTEM,
        currency: config?.currency ?? PLACEHOLDER_CURRENCY,
        today: localDate(Date.now(), config?.timeZone ?? PLACEHOLDER_TIME_ZONE),
        estimate: calculator?.lastView ?? pendingView(opened.data),
        mqttAvailable: bridge !== null,
      }),
    entities: () => ha.entities(),
    backtests: () => backtests(opened.data.bills, opened.data.projections),
    billEstimates: () => calculator?.lastBillEstimates ?? [],
    exportCsv: () => exportBillsCsv(opened.data.bills),
    publicDir: fileURLToPath(new URL('../public', import.meta.url)),
    webDir: fileURLToPath(new URL('./web', import.meta.url)),
    log,
  });
  const port = Number(process.env[PORT_ENV] ?? DEFAULT_PORT);
  server.listen(port, () => log(`Web page listening on port ${port}.`));

  /** HA, MQTT or REST, the calculator and the scheduler; waits for HA as long as it takes. */
  const connectServices = async (): Promise<void> => {
    // The client reconnects on its own (and logs it) until HA accepts the token.
    await ha.start();
    if (shuttingDown) return;
    config = await retry('Reading the Home Assistant configuration', () => ha.getConfig());
    ha.onReconnect(() => {
      ha.getConfig()
        .then((latest) => (config = latest))
        .catch((error: unknown) => log(`Reading the HA configuration failed: ${String(error)}`));
    });
    const currentConfig = (): HaConfig => {
      if (config === null) throw new Error('The Home Assistant configuration is not known yet');
      return config;
    };

    const broker = await findBroker(fetch, token, log);
    if (shuttingDown) return;
    bridge =
      broker === null
        ? null
        : await connectBridge(
            (url, options) => connect(url, options) as unknown as MqttClientLike,
            broker,
            log,
            (name, payload) => actions.runCommand(name, payload),
          );
    let publisher: SensorPublisher;
    if (bridge !== null) {
      publisher = bridge;
    } else {
      const rest = new RestPublisher({ fetch, token, log });
      try {
        await republishOnHaRestart(ha, rest);
      } catch (error) {
        // The subscription is kept and sent again after the next reconnect.
        log(`Subscribing to Home Assistant restarts failed: ${String(error)}`);
      }
      publisher = rest;
    }
    if (shuttingDown) return;

    calculator = new Calculator({
      store: opened,
      ha,
      config: currentConfig,
      fetch,
      publisher,
      now: Date.now,
      log,
    });
    const instance = calculator;
    scheduler = new Scheduler({
      daily: () => instance.daily(),
      recalculate: () => instance.run(),
      now: Date.now,
      localDate: (ms) => localDate(ms, currentConfig().timeZone),
      log,
    });
    await scheduler.start();
  };
  void connectServices().catch((error: unknown) =>
    log(`Connecting to Home Assistant failed: ${String(error)}`),
  );
}

main().catch((error: unknown) => {
  log(`Start-up failed: ${String(error)}`);
  process.exit(1);
});
