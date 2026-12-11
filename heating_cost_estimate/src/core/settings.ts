/** Checks a settings body from the API (R2). Temperatures arrive in °C (src/shared/api.ts). */
import { SETTINGS_LIMITS, type ApiError } from '../shared/api.js';
import { scheduleErrors } from './indoor.js';
import { asRecord, requireNumber, type ParseResult } from './validate.js';
import type { ScheduleBlock, Settings } from './types.js';

type Range = { min: number; max: number };

function inRange(
  body: Record<string, unknown>,
  field: string,
  range: Range,
  errors: ApiError[],
  integer = false,
): number | null {
  const value = requireNumber(body, field, errors);
  if (value === null) return null;
  if (value < range.min || value > range.max || (integer && !Number.isInteger(value))) {
    errors.push({ code: 'out_of_range', field });
    return null;
  }
  return value;
}

function entity(
  value: unknown,
  field: string,
  known: ReadonlySet<string> | null,
  errors: ApiError[],
): boolean {
  if (typeof value !== 'string' || value === '') {
    errors.push({ code: 'required', field });
    return false;
  }
  if (known !== null && !known.has(value)) {
    errors.push({ code: 'unknown_entity', field });
    return false;
  }
  return true;
}

function entityList(
  value: unknown,
  field: string,
  known: ReadonlySet<string> | null,
  errors: ApiError[],
): string[] {
  if (!Array.isArray(value)) {
    errors.push({ code: 'required', field });
    return [];
  }
  return value.filter((item) => entity(item, field, known, errors)) as string[];
}

function schedule(value: unknown, errors: ApiError[]): ScheduleBlock[] {
  if (!Array.isArray(value)) {
    errors.push({ code: 'required', field: 'schedule' });
    return [];
  }
  const blocks = value.map((item) => {
    const block = asRecord(item);
    return { start: block.start, end: block.end, setpointC: block.setpointC } as ScheduleBlock;
  });
  const malformed = blocks.some(
    (block) => typeof block.start !== 'string' || typeof block.end !== 'string',
  );
  errors.push(
    ...(malformed
      ? [{ code: 'schedule_invalid' as const, field: 'schedule' }]
      : scheduleErrors(blocks)),
  );
  return blocks;
}

/**
 * Checks every R2 value. `knownEntities` holds the entity IDs HA reports; null skips the entity
 * check (HA not reachable).
 */
export function parseSettings(
  raw: unknown,
  knownEntities: ReadonlySet<string> | null,
): ParseResult<Settings> {
  const body = asRecord(raw);
  const errors: ApiError[] = [];
  const unlimited: Range = { min: -Infinity, max: Infinity };
  const nonNegative: Range = { min: 0, max: Infinity };

  const outdoorSensor = body.outdoorSensor ?? null;
  if (outdoorSensor !== null) entity(outdoorSensor, 'outdoorSensor', knownEntities, errors);
  const costLimit = body.costLimit ?? null;
  const settings = {
    outdoorSensor,
    outdoorOffsetC: inRange(body, 'outdoorOffsetC', unlimited, errors),
    plausibilityLimitC: inRange(body, 'plausibilityLimitC', nonNegative, errors),
    indoorSensors: entityList(body.indoorSensors, 'indoorSensors', knownEntities, errors),
    thermostats: entityList(body.thermostats, 'thermostats', knownEntities, errors),
    schedule: schedule(body.schedule, errors),
    cycleStartDay: inRange(body, 'cycleStartDay', SETTINGS_LIMITS.cycleStartDay, errors, true),
    normalsYears: inRange(body, 'normalsYears', SETTINGS_LIMITS.normalsYears, errors, true),
    nonHeatingSharePct: inRange(
      body,
      'nonHeatingSharePct',
      SETTINGS_LIMITS.nonHeatingSharePct,
      errors,
    ),
    gainsOffsetC: inRange(body, 'gainsOffsetC', unlimited, errors),
    heatingOffC: inRange(body, 'heatingOffC', unlimited, errors),
    costLimit: costLimit === null ? null : inRange(body, 'costLimit', nonNegative, errors),
  };
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: settings as Settings };
}
