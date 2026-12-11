/**
 * MQTT (R5, R8, R17, R25, R29, R30, R32): broker lookup through the Supervisor, device-based
 * discovery under one device, sensor states, and commands. MQTT is optional: without a broker
 * the add-on logs once that MQTT commands are off and publishes through the REST API instead.
 */
import {
  BINARY_SENSOR_KEY,
  MQTT_BASE,
  MQTT_COMMANDS,
  MQTT_DEVICE_ID,
  MQTT_DEVICE_NAME,
  MQTT_TOPICS,
  SENSOR_KEYS,
  type ApiError,
  type EstimateView,
  type MqttCommand,
} from '../shared/api.js';
import { COST_DECIMALS } from '../core/estimate.js';
import type { LogFn } from '../core/types.js';
import type { FetchFn } from './openmeteo.js';
import {
  BINARY_SENSOR_ENTITY_ID,
  BINARY_SENSOR_NAME,
  SENSOR_NAMES,
  SUPERVISOR_REQUEST_TIMEOUT_MS,
  sensorEntityId,
  sensorValues,
  type PublishContext,
  type SensorPublisher,
} from './rest-publisher.js';

export const SUPERVISOR_MQTT_SERVICE_URL = 'http://supervisor/services/mqtt';
export const MQTT_CLIENT_ID = MQTT_BASE;
export const ORIGIN_NAME = 'Heating cost estimate add-on';
export const MQTT_COMMANDS_OFF_LOG = 'MQTT is not available: MQTT commands are off.';
const ONLINE = 'online';
const OFFLINE = 'offline';
const BINARY_ON = 'ON';
const BINARY_OFF = 'OFF';
const QOS = 1;
const COMMAND_PREFIX = `${MQTT_BASE}/cmd/`;
const MAX_PORT = 65_535;
/** Time the broker has to take the offline message on shutdown before the client is forced shut. */
export const MQTT_CLOSE_TIMEOUT_MS = 5_000;

/** A TCP port number, or null when the value is not one. */
function portOf(value: unknown): number | null {
  const port = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof port === 'number' && Number.isInteger(port) && port > 0 && port <= MAX_PORT
    ? port
    : null;
}

export interface BrokerConfig {
  host: string;
  port: number;
  ssl: boolean;
  username?: string;
  password?: string;
}

/**
 * Asks the Supervisor for the MQTT broker. Returns null when there is none or it cannot be asked,
 * and logs once that MQTT commands are off (R30).
 */
export async function findBroker(
  fetchFn: FetchFn,
  token: string,
  log: LogFn,
  url = SUPERVISOR_MQTT_SERVICE_URL,
): Promise<BrokerConfig | null> {
  try {
    const response = await fetchFn(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(SUPERVISOR_REQUEST_TIMEOUT_MS),
    });
    if (response.ok) {
      const body = (await response.json()) as { data?: Partial<BrokerConfig> };
      const data = body.data;
      const port = portOf(data?.port);
      if (data?.host && port !== null) {
        return {
          host: data.host,
          port,
          ssl: Boolean(data.ssl),
          username: data.username,
          password: data.password,
        };
      }
    }
  } catch {
    // Falls through: no broker.
  }
  log(MQTT_COMMANDS_OFF_LOG);
  return null;
}

export function brokerUrl(broker: BrokerConfig): string {
  return `${broker.ssl ? 'mqtts' : 'mqtt'}://${broker.host}:${broker.port}`;
}

/** The subset of an MQTT.js client that the bridge uses. */
export interface MqttClientLike {
  on(event: 'connect', listener: () => void): unknown;
  on(event: 'message', listener: (topic: string, payload: Buffer) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  publish(topic: string, message: string, options: { qos: 0 | 1 | 2; retain: boolean }): unknown;
  subscribe(topics: string[], options: { qos: 0 | 1 | 2 }): unknown;
  /** `force` false waits for messages in flight; the callback runs once the client is closed. */
  end(force?: boolean, callback?: () => void): unknown;
}

export interface MqttConnectOptions {
  clientId: string;
  username?: string;
  password?: string;
  will: { topic: string; payload: string; qos: 0 | 1 | 2; retain: boolean };
}

export type MqttConnect = (url: string, options: MqttConnectOptions) => MqttClientLike;

/** Runs a command; returns its errors, empty when it was applied. */
export type CommandRunner = (name: MqttCommand, payload: unknown) => Promise<ApiError[]>;

const availability = [
  { topic: MQTT_TOPICS.availability, payload_available: ONLINE, payload_not_available: OFFLINE },
  {
    topic: MQTT_TOPICS.state,
    value_template: `{{ '${ONLINE}' if value_json.available else '${OFFLINE}' }}`,
  },
];

/**
 * Template of one value of the state JSON. An unavailable estimate has no values: the template
 * gives None instead of an undefined-key error in the HA log.
 */
function valueTemplate(key: string): string {
  return `{{ value_json.${key} if value_json.available else None }}`;
}

/** The device discovery payload: one device, the six sensors and, with a limit, the binary one. */
export function discoveryPayload(context: PublishContext): Record<string, unknown> {
  const unit = context.currency === '' ? {} : { unit_of_measurement: context.currency };
  const cmps: Record<string, Record<string, unknown>> = {};
  for (const key of SENSOR_KEYS) {
    cmps[key] = {
      p: 'sensor',
      unique_id: `${MQTT_DEVICE_ID}_${key}`,
      default_entity_id: sensorEntityId(key),
      name: SENSOR_NAMES[key],
      state_topic: MQTT_TOPICS.state,
      value_template: valueTemplate(key),
      ...unit,
      suggested_display_precision: COST_DECIMALS,
      availability,
      availability_mode: 'all',
      ...(key === 'projected' ? { json_attributes_topic: MQTT_TOPICS.attributes } : {}),
    };
  }
  // Without a limit, a component with only its platform removes the entity (R25).
  cmps[BINARY_SENSOR_KEY] = context.hasLimit
    ? {
        p: 'binary_sensor',
        unique_id: `${MQTT_DEVICE_ID}_${BINARY_SENSOR_KEY}`,
        default_entity_id: BINARY_SENSOR_ENTITY_ID,
        name: BINARY_SENSOR_NAME,
        state_topic: MQTT_TOPICS.state,
        value_template: valueTemplate(BINARY_SENSOR_KEY),
        payload_on: BINARY_ON,
        payload_off: BINARY_OFF,
        availability,
        availability_mode: 'all',
      }
    : { p: 'binary_sensor' };
  return {
    dev: { identifiers: [MQTT_DEVICE_ID], name: MQTT_DEVICE_NAME },
    o: { name: ORIGIN_NAME },
    cmps,
  };
}

/** The JSON on the state topic. */
export function statePayload(view: EstimateView): Record<string, unknown> {
  const values = sensorValues(view);
  if (!view.available || values === null) {
    return { available: false, reason: view.available ? null : view.reason };
  }
  return {
    available: true,
    ...values,
    ...(view.overLimit === null
      ? {}
      : { [BINARY_SENSOR_KEY]: view.overLimit ? BINARY_ON : BINARY_OFF }),
  };
}

export interface MqttBridgeOptions {
  client: MqttClientLike;
  log: LogFn;
  runCommand: CommandRunner;
}

export class MqttBridge implements SensorPublisher {
  private last: { view: EstimateView; context: PublishContext } | null = null;
  /** Errors are logged only once the broker has accepted a connection (the connect window). */
  private connectedOnce = false;
  /** One error line per lost connection: the client retries every second while it is down. */
  private errorLogged = false;

  constructor(private readonly options: MqttBridgeOptions) {
    const { client } = options;
    client.on('connect', () => this.onConnect());
    client.on('message', (topic, payload) => void this.onMessage(topic, payload.toString()));
    client.on('error', (error) => this.onError(error));
  }

  private onError(error: Error): void {
    // Before the first connection, connectBridge logs the one R30 line instead.
    if (!this.connectedOnce || this.errorLogged) return;
    this.errorLogged = true;
    this.options.log(`MQTT error: ${error.message}`);
  }

  /** Marks the device offline (retained) and closes the client (shutdown). */
  async close(timeoutMs = MQTT_CLOSE_TIMEOUT_MS): Promise<void> {
    const { client } = this.options;
    client.publish(MQTT_TOPICS.availability, OFFLINE, { qos: QOS, retain: true });
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        client.end(true);
        resolve();
      }, timeoutMs);
      client.end(false, () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private onConnect(): void {
    this.connectedOnce = true;
    this.errorLogged = false;
    const { client } = this.options;
    client.publish(MQTT_TOPICS.availability, ONLINE, { qos: QOS, retain: true });
    client.subscribe([MQTT_TOPICS.haStatus, MQTT_TOPICS.commandWildcard], { qos: QOS });
    this.publishAll();
  }

  /** Discovery and state; again whenever HA comes online (its birth message). */
  private publishAll(): void {
    if (this.last === null) return;
    const { client } = this.options;
    client.publish(MQTT_TOPICS.discovery, JSON.stringify(discoveryPayload(this.last.context)), {
      qos: QOS,
      retain: true,
    });
    this.publishState(this.last.view);
  }

  private publishState(view: EstimateView): void {
    const { client } = this.options;
    const attributes = view.available
      ? view.attributes
      : { reason: view.reason, last_calculated: view.lastCalculated };
    client.publish(MQTT_TOPICS.attributes, JSON.stringify(attributes), { qos: QOS, retain: true });
    client.publish(MQTT_TOPICS.state, JSON.stringify(statePayload(view)), {
      qos: QOS,
      retain: true,
    });
  }

  async publish(view: EstimateView, context: PublishContext): Promise<void> {
    const changed =
      this.last === null ||
      this.last.context.currency !== context.currency ||
      this.last.context.hasLimit !== context.hasLimit;
    this.last = { view, context };
    if (changed) this.publishAll();
    else this.publishState(view);
  }

  private async onMessage(topic: string, payload: string): Promise<void> {
    if (topic === MQTT_TOPICS.haStatus) {
      if (payload === ONLINE) this.publishAll();
      return;
    }
    if (!topic.startsWith(COMMAND_PREFIX)) return;
    const name = topic.slice(COMMAND_PREFIX.length);
    // An invalid command changes nothing and logs the reason (R32).
    if (!(MQTT_COMMANDS as readonly string[]).includes(name)) {
      this.options.log(`MQTT command rejected: unknown command "${name}".`);
      return;
    }
    let body: unknown;
    try {
      body = JSON.parse(payload);
    } catch {
      this.options.log(`MQTT command ${name} rejected: the payload is not valid JSON.`);
      return;
    }
    try {
      const errors = await this.options.runCommand(name as MqttCommand, body);
      if (errors.length === 0) {
        this.options.log(`MQTT command ${name} applied.`);
        return;
      }
      const reasons = errors.map((error) =>
        error.field ? `${error.code} (${error.field})` : error.code,
      );
      this.options.log(`MQTT command ${name} rejected: ${reasons.join(', ')}.`);
    } catch (error) {
      this.options.log(`MQTT command ${name} failed: ${String(error)}`);
    }
  }
}

/** Time the broker has to accept the first connection before MQTT counts as not reachable. */
export const MQTT_CONNECT_TIMEOUT_MS = 15_000;
export const MQTT_UNREACHABLE_LOG = 'The MQTT broker is not reachable: MQTT commands are off.';

/**
 * Connects to the broker with a last will that marks the device offline. MQTT is available only
 * when the broker accepts the connection (R30); otherwise the client is closed, one line is
 * logged and null is returned, so the caller publishes through the REST API.
 */
export async function connectBridge(
  connect: MqttConnect,
  broker: BrokerConfig,
  log: LogFn,
  runCommand: CommandRunner,
  timeoutMs = MQTT_CONNECT_TIMEOUT_MS,
): Promise<MqttBridge | null> {
  let client: MqttClientLike;
  try {
    client = connect(brokerUrl(broker), {
      clientId: MQTT_CLIENT_ID,
      username: broker.username,
      password: broker.password,
      will: { topic: MQTT_TOPICS.availability, payload: OFFLINE, qos: QOS, retain: true },
    });
  } catch (error) {
    // For example a malformed broker URL: the add-on publishes through the REST API instead.
    log(`${MQTT_UNREACHABLE_LOG} (${String(error)})`);
    return null;
  }
  const bridge = new MqttBridge({ client, log, runCommand });
  const connected = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    client.on('connect', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
  if (connected) return bridge;
  client.end();
  log(MQTT_UNREACHABLE_LOG);
  return null;
}
