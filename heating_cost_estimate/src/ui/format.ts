/** Number and date formats of the page. */
import { LOCALE, STRINGS } from './strings.js';

const AMOUNT_DECIMALS = 2;
const ERROR_PCT_DECIMALS = 1;
const PRICE_CHANGE_MAX_DECIMALS = 2;

/** The ISO dates the API uses, which are what every date in the state arrives as. */
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

const amountFormat = new Intl.NumberFormat(LOCALE, {
  minimumFractionDigits: AMOUNT_DECIMALS,
  maximumFractionDigits: AMOUNT_DECIMALS,
});

const errorPctFormat = new Intl.NumberFormat(LOCALE, {
  minimumFractionDigits: ERROR_PCT_DECIMALS,
  maximumFractionDigits: ERROR_PCT_DECIMALS,
  signDisplay: 'exceptZero',
});

const priceChangeFormat = new Intl.NumberFormat(LOCALE, {
  maximumFractionDigits: PRICE_CHANGE_MAX_DECIMALS,
  signDisplay: 'exceptZero',
});

/** 1388 → "1,388.00". */
export function formatNumber(value: number): string {
  return amountFormat.format(value);
}

/** 1388, "RON" → "1,388.00 RON". */
export function formatAmount(value: number, currency: string): string {
  return STRINGS.amount(amountFormat.format(value), currency);
}

/** Back-test error: 9.1 → "+9.1%" (R37). */
export function formatErrorPct(value: number): string {
  return STRINGS.percent(errorPctFormat.format(value));
}

/** Price change: 10 → "+10%". */
export function formatPriceChange(value: number): string {
  return STRINGS.percent(priceChangeFormat.format(value));
}

/**
 * "2026-12-23" → "23 Dec 2026". The string is split rather than parsed as a Date, so the day
 * shown is the day stored and never shifts with the browser's time zone. Anything that is not an
 * ISO date is returned unchanged, so a value the API did not produce still reaches the screen.
 */
export function formatDate(iso: string): string {
  const match = ISO_DATE.exec(iso);
  if (match === null) return iso;
  const [, year, month, day] = match;
  const name = STRINGS.months[Number(month) - 1];
  return name === undefined || year === undefined || day === undefined
    ? iso
    : STRINGS.date(day, name, year);
}

/** Both ends of a range in the dd MMM yyyy format: "23 Dec 2026 – 22 Jan 2027". */
export function formatDateRange(start: string, end: string): string {
  return STRINGS.dateRange(formatDate(start), formatDate(end));
}

/** Rounds to `decimals` places; removes float noise such as 70.69999999999999. */
export function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}
