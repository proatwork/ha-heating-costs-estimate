/**
 * Temperature units (R38). The store and the API keep °C. Absolute temperatures (H, schedule,
 * setpoints, sensor readings) and temperature differences (offset, G, plausibility limit, the
 * ±1 degree step) convert differently.
 */
import type { UnitSystem } from './api.js';

const F_PER_C = 1.8;
const F_AT_ZERO_C = 32;

export function absoluteToC(value: number, unit: UnitSystem): number {
  return unit === 'imperial' ? (value - F_AT_ZERO_C) / F_PER_C : value;
}

export function absoluteFromC(valueC: number, unit: UnitSystem): number {
  return unit === 'imperial' ? valueC * F_PER_C + F_AT_ZERO_C : valueC;
}

export function differenceToC(value: number, unit: UnitSystem): number {
  return unit === 'imperial' ? value / F_PER_C : value;
}

export function differenceFromC(valueC: number, unit: UnitSystem): number {
  return unit === 'imperial' ? valueC * F_PER_C : valueC;
}

/** One degree in the HA unit, in °C: the step of the setpoint change sensors (R23). */
export function oneDegreeC(unit: UnitSystem): number {
  return differenceToC(1, unit);
}

export function unitSymbol(unit: UnitSystem): string {
  return unit === 'imperial' ? '°F' : '°C';
}
