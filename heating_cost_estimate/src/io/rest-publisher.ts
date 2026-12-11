/**
 * Publishes the sensors through the HA REST API when MQTT is not available (R29). HA forgets
 * these states on restart, so they are published again after a WebSocket reconnect and on
 * `homeassistant_started`, within 1 minute, and retried until HA accepts them.
 */
import {
  BINARY_SENSOR_KEY,
  MQTT_BASE,
  SENSOR_KEYS,
  type EstimateView,
  type SensorKey,
} from '../shared/api.js';
import { COST_DECIMALS } from '../core/estimate.js';
import type { LogFn } from '../core/types.js';
import { HA_STARTED_EVENT, type HaClient } from './ha.js';
import { HTTP_STATUS } from './http-status.js';
import type { FetchFn } from './openmeteo.js';

export const CORE_API_URL = 'http://supervisor/core/api';
/** Time limit of one request to the Supervisor or the HA REST API. */
export const SUPERVISOR_REQUEST_TIMEOUT_MS = 10_000;
/** After an HA restart, failed posts are retried this often, within R29's 1 minute ... */
export const REPUBLISH_RETRY_MS = 10_000;
/** ... and for at most this long. */
export const REPUBLISH_MAX_MS = 3 * 60_000;
export const UNAVAILABLE = 'unavailable';
const BINARY_ON = 'on';
const BINARY_OFF = 'off';

/** Entity names (English, R39); HA shows them and the user can rename MQTT entities. */
export const SENSOR_NAMES: Record<SensorKey, string> = {
  projected: 'Projected cost',
  projected_mild: 'Projected cost, mild',
  projected_cold: 'Projected cost, cold',
  cost_so_far: 'Cost so far',
  setpoint_minus_change: 'Change for setpoint -1 degree',
  setpoint_plus_change: 'Change for setpoint +1 degree',
};
export const BINARY_SENSOR_NAME = 'Projected cost over limit';

export interface PublishContext {
  /** HA currency; empty when HA reports none. */
  currency: string;
  /** True when a cost limit is configured (R25). */
  hasLimit: boolean;
}

/** Publishes the estimate as HA entities (MQTT or REST). */
export interface SensorPublisher {
  publish(view: EstimateView, context: PublishContext): Promise<void>;
}

/** The value of each sensor, or null when the estimate is unavailable. */
export function sensorValues(view: EstimateView): Record<SensorKey, number> | null {
  if (!view.available) return null;
  return {
    projected: view.central,
    projected_mild: view.mild,
    projected_cold: view.cold,
    cost_so_far: view.costSoFar,
    setpoint_minus_change: view.setpointMinusChange,
    setpoint_plus_change: view.setpointPlusChange,
  };
}

export const sensorEntityId = (key: SensorKey) => `sensor.${MQTT_BASE}_${key}`;
export const BINARY_SENSOR_ENTITY_ID = `binary_sensor.${MQTT_BASE}_${BINARY_SENSOR_KEY}`;

export interface RestPublisherOptions {
  fetch: FetchFn;
  token: string;
  log: LogFn;
  baseUrl?: string;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class RestPublisher implements SensorPublisher {
  private last: { view: EstimateView; context: PublishContext } | null = null;
  /** Whether HA has the binary sensor; unknown at start, as an earlier run may have left it. */
  private binaryPresent: boolean | null = null;
  private readonly baseUrl: string;
  /** The running republish; a reconnect and `homeassistant_started` share one. */
  private republishing: Promise<void> | null = null;

  constructor(private readonly options: RestPublisherOptions) {
    this.baseUrl = options.baseUrl ?? CORE_API_URL;
  }

  async publish(view: EstimateView, context: PublishContext): Promise<void> {
    this.last = { view, context };
    const failures = await this.send(view, context);
    if (failures.length > 0) this.logFailures(failures);
  }

  /**
   * Publishes the last estimate again after an HA restart. Retries every REPUBLISH_RETRY_MS until
   * every post succeeds, for at most REPUBLISH_MAX_MS (R29).
   */
  republish(): Promise<void> {
    this.republishing ??= this.republishUntilAccepted().finally(() => {
      this.republishing = null;
    });
    return this.republishing;
  }

  private async republishUntilAccepted(): Promise<void> {
    const deadline = Date.now() + REPUBLISH_MAX_MS;
    this.binaryPresent = null;
    let logged = false;
    while (this.last !== null) {
      // Each attempt sends the latest estimate.
      const failures = await this.send(this.last.view, this.last.context);
      if (failures.length === 0) return;
      if (Date.now() + REPUBLISH_RETRY_MS > deadline) {
        this.options.log(
          `Publishing the sensors after an HA restart still fails for: ${failures.join(', ')}; ` +
            'giving up until the next calculation.',
        );
        return;
      }
      if (!logged) {
        this.logFailures(failures);
        logged = true;
      }
      await sleep(REPUBLISH_RETRY_MS);
    }
  }

  private logFailures(failures: readonly string[]): void {
    this.options.log(`Publishing sensors through the HA API failed for: ${failures.join(', ')}.`);
  }

  /** Posts every sensor; returns the keys that failed. */
  private async send(view: EstimateView, context: PublishContext): Promise<string[]> {
    const values = sensorValues(view);
    const unit = context.currency === '' ? {} : { unit_of_measurement: context.currency };
    const failures: string[] = [];
    for (const key of SENSOR_KEYS) {
      const attributes: Record<string, unknown> = { ...unit, friendly_name: SENSOR_NAMES[key] };
      if (!view.available) attributes.reason = view.reason;
      if (key === 'projected') {
        if (view.available) Object.assign(attributes, view.attributes);
        else attributes.last_calculated = view.lastCalculated;
      }
      const state = values === null ? UNAVAILABLE : values[key].toFixed(COST_DECIMALS);
      if (!(await this.post(sensorEntityId(key), state, attributes))) failures.push(key);
    }

    if (context.hasLimit) {
      const state = !view.available ? UNAVAILABLE : view.overLimit ? BINARY_ON : BINARY_OFF;
      const attributes: Record<string, unknown> = { friendly_name: BINARY_SENSOR_NAME };
      if (!view.available) attributes.reason = view.reason;
      if (await this.post(BINARY_SENSOR_ENTITY_ID, state, attributes)) this.binaryPresent = true;
      else failures.push(BINARY_SENSOR_KEY);
    } else if (this.binaryPresent !== false) {
      // No limit: the binary sensor must not exist (R25).
      if (await this.remove(BINARY_SENSOR_ENTITY_ID)) this.binaryPresent = false;
      else failures.push(BINARY_SENSOR_KEY);
    }
    return failures;
  }

  private async request(
    method: string,
    entityId: string,
    body?: unknown,
  ): Promise<Response | null> {
    try {
      return await this.options.fetch(`${this.baseUrl}/states/${entityId}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.options.token}`,
          'Content-Type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(SUPERVISOR_REQUEST_TIMEOUT_MS),
      });
    } catch {
      return null;
    }
  }

  private async post(entityId: string, state: string, attributes: Record<string, unknown>) {
    const response = await this.request('POST', entityId, { state, attributes });
    return response !== null && response.ok;
  }

  private async remove(entityId: string): Promise<boolean> {
    const response = await this.request('DELETE', entityId);
    return response !== null && (response.ok || response.status === HTTP_STATUS.notFound);
  }
}

/** Publishes again after a WebSocket reconnect and on `homeassistant_started` (R29). */
export async function republishOnHaRestart(
  ha: Pick<HaClient, 'onReconnect' | 'subscribe'>,
  publisher: RestPublisher,
): Promise<void> {
  const republish = () => void publisher.republish();
  ha.onReconnect(republish);
  await ha.subscribe(HA_STARTED_EVENT, republish);
}
