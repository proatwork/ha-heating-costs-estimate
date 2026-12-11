/**
 * The estimate: the six cost sensors, the central sensor's attributes and the limit sensor
 * (R23–R25), with the degraded and unavailable states (R27, R28). Pure: every input is given.
 */
import type {
  DegradedReason,
  EstimateAttributes,
  EstimateView,
  UnavailableReason,
} from '../shared/api.js';
import { oneDegreeC } from '../shared/units.js';
import { hasRealAmount, latestBill, realAmount } from './bills.js';
import { currentCycle, daySource, type Cycle } from './cycle.js';
import {
  daysInclusive,
  eachDay,
  hoursInLocalDay,
  hoursPassedToday,
  isoWithOffset,
  localDate,
} from './dates.js';
import { degreeDays } from './hdd.js';
import { futureIndoorValue, pastIndoorValue, scheduleMean } from './indoor.js';
import { roundTo } from './math.js';
import { buildModel, periodCost, type WalkForwardBill } from './model.js';
import { mildColdShifts, normalFor, normalsYears, type DailySeries } from './normals.js';
import { outdoorDayMean } from './outdoor.js';
import { amountAtCurrentPrice } from './prices.js';
import type {
  Bill,
  DaySource,
  ForecastDay,
  IsoDate,
  LogFn,
  PriceChange,
  Settings,
  UnitSystem,
} from './types.js';

/** Decimals of the cost sensors (R23). */
export const COST_DECIMALS = 2;

export interface WeatherData {
  /** Historical daily means, °C: the archive, with recent days filled from the forecast service. */
  historical: DailySeries;
  /** Forecast highs and lows, today included, °C. */
  forecast: Readonly<Record<IsoDate, ForecastDay>>;
  /** False until the historical service has answered once (R28). */
  archiveEverAnswered: boolean;
  /** The last historical request failed; cached data is in use (R27). */
  archiveFailed: boolean;
  /** The last forecast request failed (R27). */
  forecastFailed: boolean;
}

export interface SensorData {
  /** Outdoor sensor hourly means per local day, °C; null when no outdoor sensor is configured. */
  outdoorHourly: Readonly<Record<IsoDate, number[]>> | null;
  /** Per day, the daily means of the indoor sensors that have data, °C. */
  indoorDaily: Readonly<Record<IsoDate, number[]>>;
  /** Per day, the daily mean targets of the thermostats that have data, °C. */
  thermostatDaily: Readonly<Record<IsoDate, number[]>>;
  /** Current targets of the thermostats that have one, °C. */
  currentTargets: readonly number[];
}

export interface EstimateInput {
  nowMs: number;
  timeZone: string;
  unitSystem: UnitSystem;
  settings: Settings;
  bills: readonly Bill[];
  priceChanges: readonly PriceChange[];
  override: IsoDate | null;
  weather: WeatherData;
  sensors: SensorData;
  /** Error of the last back-test (R37), or null when none exists. */
  lastBillErrorPct: number | null;
}

export interface EstimateResult {
  view: EstimateView;
  /** null with no bills. */
  cycle: Cycle | null;
  /**
   * Every bill with the days, HDD and amounts the model saw (R46). The walk-forward estimates are
   * built from these by src/core/backtest.ts, which cannot be imported here.
   */
  billFits: WalkForwardBill[];
}

interface DayValues {
  source: DaySource;
  outdoorC: number;
  indoorC: number;
}

class MissingOutdoorData extends Error {}

/**
 * Which service a fallback to normals stands in for: the forecast (forecast days and today) or
 * the historical archive (past measured days).
 */
type FallbackOrigin = 'forecast' | 'archive';

/** Computes the outdoor and indoor values of any day (R11–R15) for one estimate run. */
class DayResolver {
  readonly today: IsoDate;
  private readonly hoursToday: number;
  private readonly years: number[];
  private readonly normals = new Map<IsoDate, number | null>();
  /** The services whose data was missing, so that a value fell back to its normal. */
  readonly fallbacks = new Set<FallbackOrigin>();

  constructor(
    private readonly input: EstimateInput,
    private readonly scheduleC: number,
    private readonly log: LogFn,
  ) {
    this.today = localDate(input.nowMs, input.timeZone);
    this.hoursToday = hoursPassedToday(input.nowMs, input.timeZone);
    this.years = normalsYears(this.today, input.settings.normalsYears);
  }

  get normalsWindow(): readonly number[] {
    return this.years;
  }

  normal(date: IsoDate): number | null {
    if (!this.normals.has(date)) {
      this.normals.set(date, normalFor(date, this.input.weather.historical, this.years));
    }
    return this.normals.get(date) ?? null;
  }

  private forecastMean(date: IsoDate): number | null {
    const day = this.input.weather.forecast[date];
    return day === undefined ? null : (day.highC + day.lowC) / 2;
  }

  private fallbackToNormal(date: IsoDate, origin: FallbackOrigin): number {
    // R28: a past day without usable sensor data needs the historical service to have answered
    // once. Forecast past days can fill recent days (and so normals) before it ever has.
    if (origin === 'archive' && !this.input.weather.archiveEverAnswered) {
      throw new MissingOutdoorData();
    }
    const normal = this.normal(date);
    if (normal === null) throw new MissingOutdoorData();
    this.fallbacks.add(origin);
    return normal;
  }

  private outdoor(date: IsoDate, source: DaySource): number {
    const { settings, sensors, weather, timeZone } = this.input;
    if (source === 'measured') {
      const isToday = date === this.today;
      const result = outdoorDayMean(
        {
          date,
          hoursCounted: isToday ? this.hoursToday : hoursInLocalDay(date, timeZone),
          sensorHourly: sensors.outdoorHourly === null ? null : (sensors.outdoorHourly[date] ?? []),
          offsetC: settings.outdoorOffsetC,
          plausibilityLimitC: settings.plausibilityLimitC,
          referenceC: isToday ? this.forecastMean(date) : (weather.historical[date] ?? null),
        },
        this.log,
      );
      // Today's reference value comes from the forecast service (R11).
      return result.valueC ?? this.fallbackToNormal(date, isToday ? 'forecast' : 'archive');
    }
    if (source === 'forecast') {
      const forecastC = weather.forecastFailed ? null : this.forecastMean(date);
      return forecastC ?? this.fallbackToNormal(date, 'forecast');
    }
    const normal = this.normal(date);
    if (normal === null) throw new MissingOutdoorData();
    return normal;
  }

  private indoor(date: IsoDate, source: DaySource): number {
    const { sensors } = this.input;
    if (source === 'measured') {
      return pastIndoorValue({
        sensorDailyMeans: sensors.indoorDaily[date] ?? [],
        thermostatDailyMeans: sensors.thermostatDaily[date] ?? [],
        scheduleMeanC: this.scheduleC,
      });
    }
    return futureIndoorValue(sensors.currentTargets, this.scheduleC);
  }

  /** Throws MissingOutdoorData when the day has no outdoor value at all (R28). */
  day(date: IsoDate): DayValues {
    const source = daySource(date, this.today);
    return { source, outdoorC: this.outdoor(date, source), indoorC: this.indoor(date, source) };
  }
}

function unavailable(reason: UnavailableReason, lastCalculated: string, cycle: Cycle | null) {
  return { view: { available: false as const, reason, lastCalculated }, cycle, billFits: [] };
}

function degradedReason(
  weather: WeatherData,
  fallbacks: ReadonlySet<FallbackOrigin>,
): DegradedReason | null {
  if (weather.forecastFailed || fallbacks.has('forecast')) return 'forecast_unavailable';
  if (weather.archiveFailed || fallbacks.has('archive')) return 'archive_unavailable';
  return null;
}

export function computeEstimate(input: EstimateInput, log: LogFn): EstimateResult {
  const { settings, timeZone } = input;
  const lastCalculated = isoWithOffset(input.nowMs, timeZone);
  const today = localDate(input.nowMs, timeZone);
  const cycle = currentCycle({
    lastBillEnd: latestBill(input.bills)?.end ?? null,
    cycleStartDay: settings.cycleStartDay,
    override: input.override,
    today,
  });
  if (cycle === null) return unavailable('no_bills', lastCalculated, cycle);
  const scheduleC = scheduleMean(settings.schedule);
  if (scheduleC === null) return unavailable('not_configured', lastCalculated, cycle);

  const resolver = new DayResolver(input, scheduleC, log);
  const hdd = (indoorC: number, outdoorC: number) =>
    degreeDays(indoorC, outdoorC, settings.gainsOffsetC, settings.heatingOffC);

  try {
    // Bills: HDD over each bill's own days, prices converted first (R9).
    const billFits: WalkForwardBill[] = input.bills.map((bill) => {
      let billHdd = 0;
      for (const date of eachDay(bill.start, bill.end)) {
        const day = resolver.day(date);
        billHdd += hdd(day.indoorC, day.outdoorC);
      }
      // An estimated bill with an actual amount counts as real, at that amount (R20).
      const nominalAmount = realAmount(bill);
      return {
        id: bill.id,
        start: bill.start,
        end: bill.end,
        days: daysInclusive(bill.start, bill.end),
        hdd: billHdd,
        amount: amountAtCurrentPrice({ ...bill, amount: nominalAmount }, input.priceChanges),
        nominalAmount,
        estimated: !hasRealAmount(bill),
      };
    });
    const model = buildModel(billFits, settings.nonHeatingSharePct);
    if (model === null) return unavailable('no_bills', lastCalculated, cycle);

    const cycleDays = eachDay(cycle.start, cycle.end).map((date) => resolver.day(date));
    const normalDates = eachDay(cycle.start, cycle.end).filter(
      (date) => daySource(date, today) === 'normal',
    );
    const shifts = mildColdShifts(normalDates, input.weather.historical, resolver.normalsWindow);
    const step = oneDegreeC(input.unitSystem);

    const totals = { central: 0, mild: 0, cold: 0, minus: 0, plus: 0, soFar: 0 };
    for (const day of cycleDays) {
      const future = day.source !== 'measured';
      const isNormal = day.source === 'normal';
      const central = hdd(day.indoorC, day.outdoorC);
      totals.central += central;
      totals.mild += isNormal ? hdd(day.indoorC, day.outdoorC + shifts.mildC) : central;
      totals.cold += isNormal ? hdd(day.indoorC, day.outdoorC + shifts.coldC) : central;
      totals.minus += future ? hdd(day.indoorC - step, day.outdoorC) : central;
      totals.plus += future ? hdd(day.indoorC + step, day.outdoorC) : central;
      if (!future) totals.soFar += central;
    }
    const days = cycleDays.length;
    const cost = (degreeDaysTotal: number, dayCount = days) =>
      periodCost(model, dayCount, degreeDaysTotal);
    const centralCost = cost(totals.central);
    const round = (value: number) => roundTo(value, COST_DECIMALS);
    const central = round(centralCost);

    const reason = degradedReason(input.weather, resolver.fallbacks);
    const attributes: EstimateAttributes = {
      cycle_start: cycle.start,
      cycle_end: cycle.end,
      measured_days: cycle.measuredDays,
      forecast_days: cycle.forecastDays,
      normal_days: cycle.normalDays,
      model: model.kind,
      last_calculated: lastCalculated,
      status: cycle.awaitingBill ? 'awaiting_bill' : reason === null ? 'ok' : 'degraded',
      reason,
    };
    if (input.lastBillErrorPct !== null) attributes.last_bill_error_pct = input.lastBillErrorPct;

    return {
      cycle,
      billFits,
      view: {
        available: true,
        central,
        mild: round(cost(totals.mild)),
        cold: round(cost(totals.cold)),
        costSoFar: round(cost(totals.soFar, cycle.measuredDays)),
        setpointMinusChange: round(cost(totals.minus) - centralCost),
        setpointPlusChange: round(cost(totals.plus) - centralCost),
        overLimit: settings.costLimit === null ? null : central > settings.costLimit,
        attributes,
      },
    };
  } catch (error) {
    if (error instanceof MissingOutdoorData) {
      return unavailable('no_outdoor_data', lastCalculated, cycle);
    }
    throw error;
  }
}
