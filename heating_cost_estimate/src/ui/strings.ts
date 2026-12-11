/**
 * Every user-visible text of the web page (R39). A translation changes only this file.
 * scripts/check-strings.mjs fails on word-like literals in any other src/ui file.
 */
import { CSV_HEADER, CSV_NO, CSV_YES } from '../shared/api.js';
import type { ApiError, ErrorCode } from '../shared/api.js';

/** Locale for number formatting. */
export const LOCALE = 'en';

const ERROR_MESSAGES: Record<ErrorCode, string> = {
  required: 'a value is required',
  invalid_date: 'not a valid date (YYYY-MM-DD)',
  invalid_number: 'not a valid number',
  out_of_range: 'the value is out of range',
  end_before_start: 'the end date is before the start date',
  amount_not_positive: 'the amount must be more than zero',
  overlap: 'the dates overlap another bill',
  duplicate: 'an entry for this date exists already',
  not_found: 'the item does not exist any more; reload the page',
  schedule_invalid: 'the blocks must cover 24 h (00:00 to 24:00) without overlap',
  unknown_entity: 'Home Assistant does not know this entity',
  csv_bad_header: `the first line must be "${CSV_HEADER}"`,
  csv_wrong_columns: 'the line must have as many columns as the header line',
  csv_bad_flag: `"estimated" must be "${CSV_YES}" or "${CSV_NO}"`,
  actual_needs_estimated: 'an actual amount is only for a bill marked estimated',
};

/** Labels of request-body fields, used when an error names a field. */
const FIELD_LABELS: Record<string, string> = {
  start: 'Start',
  end: 'End',
  amount: 'Amount',
  estimated: 'Estimated',
  actualAmount: 'Actual amount',
  date: 'Date',
  percent: 'Change',
};

export const STRINGS = {
  appTitle: 'Heating cost estimate',
  tabs: {
    bills: 'Bills',
    settings: 'Settings',
    backtest: 'Back-test',
  },
  footer: {
    text: 'Weather data by Open-Meteo.com',
    url: 'https://open-meteo.com/',
  },
  loading: 'Loading…',
  retry: 'Try again',
  loadFailed: 'The page could not load the add-on data.',
  requestFailed: 'The request failed. See the add-on log for details.',
  fieldsInvalid: 'Correct the marked fields.',
  /** "Start: the end date is before the start date". */
  fieldError: (label: string, message: string) => `${label}: ${message}`,
  /** "line 3: the dates overlap another bill" (R33, AC43). */
  csvLineError: (line: number, message: string) => `line ${line}: ${message}`,
  amount: (value: string, currency: string) => `${value} ${currency}`,
  percent: (value: string) => `${value}%`,
  dateRange: (start: string, end: string) => `${start} – ${end}`,
  /** Abbreviated month names, January first, for the dd MMM yyyy date format. */
  months: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  /** "23", "Dec", "2026" → "23 Dec 2026". */
  date: (day: string, month: string, year: string) => `${day} ${month} ${year}`,
  settings: {
    sensorsHeading: 'Sensors and thermostats',
    sensorsHelp:
      'Where the add-on reads the temperatures it needs. Everything here is optional: without any of it, the add-on uses weather data for your home location and the setpoint you give below.',
    scheduleHeading: 'Indoor temperature you heat to (setpoint)',
    modelHeading: 'Cycle and cost model',
    modelHelp:
      'How the add-on turns temperatures into money. The defaults suit most homes; change them only if the estimate is consistently off.',
    outdoorSensor: 'Outdoor temperature sensor (optional)',
    noOutdoorSensor: 'None: use weather data',
    outdoorSensorHelp:
      'Your own outdoor thermometer, used for the outdoor temperature of days that have already happened. Leave it on "None" to use weather data instead. Even with a sensor, the add-on falls back to weather data for any day the sensor missed more than a fifth of the hours. The rest of the cycle always comes from the forecast and from past-year normals.',
    outdoorOffset: (unit: string) => `Outdoor sensor offset (${unit})`,
    outdoorOffsetHelp:
      'Added to every reading of the outdoor sensor. Use a negative value when the sensor sits in the sun or against a warm wall and reads too high.',
    plausibilityLimit: (unit: string) => `Outdoor sensor plausibility limit (${unit})`,
    plausibilityLimitHelp:
      "If the sensor's daily average differs from the weather service by more than this, the add-on distrusts the sensor and uses the weather data for that day. Today is compared against today's forecast.",
    indoorSensors: 'Indoor temperature sensors (optional)',
    indoorSensorsHelp:
      "The rooms you heat. For days that have passed, their daily averages are combined with equal weight into one indoor temperature, and if they have no data for a day the add-on falls back to your thermostats, then to the setpoint below. The rest of the cycle uses your thermostats' current target instead.",
    thermostats: 'Thermostats (optional)',
    thermostatsHelp:
      'Used for the indoor temperature of past days when the sensors above have no data, and their current target is what the rest of the cycle is projected at. With none, the setpoint below is used. The add-on keeps its own record of thermostat targets for 90 days.',
    noEntities: 'Home Assistant has no entities of this type.',
    noneSelected: 'None selected.',
    addEntity: 'Add an entity…',
    allEntitiesPicked: 'All entities are selected.',
    removeEntity: 'Remove',
    removeEntityLabel: (entity: string) => `Remove ${entity}`,
    addEntityButton: 'Add',
    entitiesFailed: 'The entity list could not load. The current selection is kept.',
    entityOption: (name: string, entityId: string) =>
      name === entityId ? entityId : `${name} (${entityId})`,
    scheduleHelp:
      'The temperature you set on the thermostat, for example 21. The estimate falls back to it for a past day when your indoor sensors and thermostats have no data, and for the rest of the cycle when no thermostat reports a current target. ' +
      'If you keep one temperature all day, use one block from 00:00 to 24:00. For a lower night temperature, add a block for each part of the day (for example 06:00–22:00 at 21 and 22:00–06:00 at 19). The blocks must cover the whole day without overlap, and are the same on every day of the week.',
    blockStart: 'Start (HH:MM)',
    blockEnd: 'End (HH:MM)',
    blockSetpoint: (unit: string) => `Temperature (${unit})`,
    timePlaceholder: 'HH:MM',
    addBlock: 'Add block',
    removeBlock: 'Remove block',
    normalsYears: 'Normals window (years)',
    normalsYearsHelp:
      'How many past years the add-on averages to decide what a normal day of the year looks like. Days of the cycle that are beyond the forecast are priced with those normals.',
    nonHeatingSharePct: 'Non-heating share (%)',
    nonHeatingSharePctHelp:
      'The part of a bill you pay whatever the weather: standing charges, hot water, cooking. It drives the estimate while only one of your bills is a real meter reading, and whenever the fit across several bills fails. With two or more real bills the add-on normally works the split out from the bills themselves.',
    gainsOffset: (unit: string) => `Internal-gains offset G (${unit})`,
    gainsOffsetHelp:
      'How much your home heats itself for free, from people, cooking, appliances and sun. It is subtracted from the indoor temperature before the heating demand of a day is worked out, for your past bills and for the current cycle alike, so it changes how the cost is split between cold and mild days rather than simply raising or lowering the total. Leave the default unless the estimate is consistently off.',
    heatingOff: (unit: string) => `Heating-off threshold H (${unit})`,
    heatingOffHelp:
      'Above this outdoor daily average, the add-on assumes the heating stays off and the day costs only the standing amount.',
    costLimit: (currency: string) => `Cost limit for the alert (${currency}, optional)`,
    costLimitHelp:
      'Switches on an alert entity in Home Assistant when the projected cost of the cycle rises above this amount. Leave it empty for no alert.',
    save: 'Save settings',
    saved: 'Settings saved.',
  },
  bills: {
    heading: 'Bills',
    empty: 'No bills yet. Add a bill or import a CSV file.',
    start: 'Start',
    end: 'End',
    amount: (currency: string) => `Amount (${currency})`,
    estimated: 'Estimated',
    estimatedHelp: 'Estimated: the supplier issued the bill without a meter reading.',
    actual: (currency: string) => `Actual (${currency})`,
    actualAmount: (currency: string) => `Actual amount (${currency}, optional)`,
    actualHelp:
      'For an estimated bill, once you know what the period really cost (for example from your own meter reading). The estimate then learns from this amount instead of the estimated one. Leave it empty while you do not know it.',
    noActual: '–',
    /** Shown on a bill with a real amount: the add-on's last projection for that cycle. */
    estimateHint: (amount: string, date: string, error: string) =>
      `Add-on estimate: ${amount} on ${date} (${error})`,
    estimateHintToggle: 'Show what the add-on estimated for this bill',
    /** R46: built from the earlier bills after the fact, so it carries no date. */
    walkForwardHint: (amount: string, error: string) =>
      `Estimate from earlier bills: ${amount} (${error})`,
    walkForwardToggle: 'Show what the add-on would have estimated for this bill',
    yes: 'yes',
    no: 'no',
    actions: 'Actions',
    add: 'Add bill',
    addHeading: 'Add bill',
    editHeading: 'Edit bill',
    edit: 'Edit',
    delete: 'Delete',
    save: 'Save bill',
    cancel: 'Cancel',
    confirmDelete: (start: string, end: string) => `Delete the bill ${start} – ${end}?`,
    priceHeading: 'Price changes',
    priceEmpty: 'No price changes.',
    priceDate: 'From date',
    pricePercent: 'Change (%)',
    priceAdd: 'Add price change',
    confirmPriceDelete: (date: string) => `Delete the price change of ${date}?`,
    cycleHeading: 'Current cycle',
    currentCycle: (range: string) => `Current cycle: ${range}`,
    noCycle: 'The current cycle starts after the first bill.',
    overrideCurrent: (date: string) => `Cycle end override: ${date}`,
    overrideNone: 'Cycle end override: none (the default cycle applies).',
    overrideEnd: 'Cycle end',
    overrideSet: 'Set cycle end',
    overrideClear: 'Clear override',
    overrideHelp: 'The override is cleared when you add a bill.',
    cycleStartDay: 'Default cycle start day (1–28)',
    cycleStartDayHelp:
      'The day of the month your billing cycle normally starts. The cycle begins the day after your most recent bill, and this setting fixes where it ends; a cycle end override below replaces that end. Days 29 to 31 are missing from some months, so 28 is the highest you can pick.',
    cycleStartDaySave: 'Save start day',
    cycleStartDaySaved: 'Start day saved.',
    csvHeading: 'Import and export (CSV)',
    csvFormat: `Format: a header line "${CSV_HEADER}", then one bill per line, dates YYYY-MM-DD, "." as decimal separator, estimated "${CSV_YES}" or "${CSV_NO}", actual_amount empty or a number (only on an estimated bill). Files without the actual_amount column import too.`,
    csvFile: 'CSV file',
    csvImport: 'Import',
    csvNoFile: 'Select a CSV file first.',
    csvFailed: 'Nothing was imported. Correct these lines and import the file again:',
    csvImported: (count: number) => (count === 1 ? '1 bill imported.' : `${count} bills imported.`),
    csvExport: 'Export bills (CSV)',
  },
  backtest: {
    heading: 'Back-test',
    intro:
      'For each bill whose cycle has stored daily projections, the chart compares the projections with the bill.',
    empty:
      'No back-test yet. The add-on stores a projection each day; when you add the bill of that cycle, the back-test shows here.',
    billHeading: (range: string) => `Bill ${range}`,
    estimatedMark: 'estimated',
    billAmount: (amount: string) => `Bill amount: ${amount}`,
    actualAmount: (amount: string) => `Actual amount: ${amount}`,
    billDates: (range: string) => `Bill dates: ${range}`,
    projectionDates: (range: string) => `Projection cycle: ${range}`,
    noProjections: 'No projections are stored for this cycle.',
    chartLabel: (range: string) => `Daily projections for ${range} and the bill amount`,
    legendProjection: 'Projected cost',
    legendBill: 'Bill amount',
    legendActual: 'Actual amount',
    pointTitle: (date: string, amount: string) => `${date}: ${amount}`,
    rowLabels: {
      day7: 'Day 7',
      middle: 'Middle day',
      last: 'Last day',
    },
    columnRow: 'Projection',
    columnDay: 'Day',
    columnDate: 'Date',
    columnProjected: (currency: string) => `Projected (${currency})`,
    columnError: 'Error',
    none: '–',
  },
};

export function errorMessage(code: ErrorCode): string {
  return ERROR_MESSAGES[code];
}

/**
 * The text of one API error, with its CSV line or its field label when it has one.
 * `label` overrides the default label of the error's field.
 */
export function describeError(error: ApiError, label?: string): string {
  const message = errorMessage(error.code);
  if (error.line !== undefined) return STRINGS.csvLineError(error.line, message);
  if (error.field !== undefined) {
    return STRINGS.fieldError(label ?? FIELD_LABELS[error.field] ?? error.field, message);
  }
  return message;
}
