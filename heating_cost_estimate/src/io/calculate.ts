/**
 * One calculation run: refresh the weather cache, read the HA history the estimate needs, compute
 * the estimate, store the day's projection (R36) and publish the sensors. The daily run also
 * records yesterday's thermostat targets (R35). A failed HA read falls back to the next source
 * of R11–R13, so the run still computes, stores and publishes.
 */
import type { BillEstimate, EstimateView } from '../shared/api.js';
import { lastBillErrorPct, recordProjection, walkForwardEstimates } from '../core/backtest.js';
import { latestBill } from '../core/bills.js';
import { currentCycle } from '../core/cycle.js';
import {
  addDays,
  contiguousRanges,
  eachDay,
  groupByLocalDay,
  localDate,
  minDate,
  splitRange,
  startOfLocalDay,
  yearOf,
  type DateRange,
  type HourlyPoint,
} from '../core/dates.js';
import { computeEstimate, type SensorData } from '../core/estimate.js';
import type { IsoDate, LogFn, Settings } from '../core/types.js';
import { dailyMeans, recordYesterdayTargets, type HaClient, type HaConfig } from './ha.js';
import { refreshWeather, type FetchFn } from './openmeteo.js';
import type { SensorPublisher } from './rest-publisher.js';
import { type Store, type StoreData } from './store.js';

/** Longest span of one HA statistics or history request. */
export const MAX_REQUEST_DAYS = 31;

export interface CalculatorOptions {
  store: Store;
  ha: Pick<HaClient, 'hourlyMeans' | 'targetHourlyMeans' | 'currentTargets'>;
  config: () => HaConfig;
  fetch: FetchFn;
  publisher: SensorPublisher;
  now: () => number;
  log: LogFn;
}

/** Hourly points per entity, gathered over several requests; one point per hour. */
class SeriesCollector {
  private readonly series = new Map<string, Map<number, HourlyPoint>>();

  add(chunk: ReadonlyMap<string, readonly HourlyPoint[]>): void {
    for (const [id, points] of chunk) {
      const byHour = this.series.get(id) ?? new Map<number, HourlyPoint>();
      for (const point of points) byHour.set(point.startMs, point);
      this.series.set(id, byHour);
    }
  }

  get(id: string): HourlyPoint[] {
    return [...(this.series.get(id)?.values() ?? [])].sort((a, b) => a.startMs - b.startMs);
  }
}

/** The ranges of the days, each at most MAX_REQUEST_DAYS long. */
function requestRanges(days: Iterable<IsoDate>): DateRange[] {
  return contiguousRanges(days).flatMap((range) => splitRange(range, MAX_REQUEST_DAYS));
}

/** Per day, the daily means of every entity that has data that day. */
function dailyMeansByDay(
  series: Map<string, HourlyPoint[]>,
  timeZone: string,
): Record<IsoDate, number[]> {
  const days: Record<IsoDate, number[]> = {};
  for (const points of series.values()) {
    for (const [day, value] of Object.entries(dailyMeans(points, timeZone))) {
      (days[day] ??= []).push(value);
    }
  }
  return days;
}

export class Calculator {
  private view: EstimateView | null = null;
  /** The walk-forward estimate of each bill that has one (R46); empty before the first run. */
  private billEstimates: BillEstimate[] = [];
  /** Set when a Home Assistant read of the current run failed and a fallback was used. */
  private haReadFailed = false;
  /** Log lines already written; the same plausibility line is not repeated every run. */
  private readonly logged = new Set<string>();

  constructor(private readonly options: CalculatorOptions) {}

  /** The last computed estimate, or null before the first run. */
  get lastView(): EstimateView | null {
    return this.view;
  }

  /** The walk-forward estimates of the last run (R46); empty before the first one. */
  get lastBillEstimates(): readonly BillEstimate[] {
    return this.billEstimates;
  }

  private logOnce = (message: string): void => {
    if (this.logged.has(message)) return;
    this.logged.add(message);
    this.options.log(message);
  };

  /** The daily run: record yesterday's thermostat targets (R35), then calculate. */
  async daily(): Promise<void> {
    const { store, ha, config } = this.options;
    const { timeZone, unitSystem } = config();
    const today = localDate(this.options.now(), timeZone);
    try {
      const record = await recordYesterdayTargets(ha, {
        record: store.data.thermostatRecord,
        thermostats: store.data.settings.thermostats,
        today,
        timeZone,
        unit: unitSystem,
      });
      if (record !== null) await store.update((data) => ({ ...data, thermostatRecord: record }));
    } catch (error) {
      this.options.log(`Recording the thermostat targets failed: ${String(error)}`);
    }
    await this.run();
  }

  /**
   * One calculation. The estimate is always computed, stored and published; when a Home
   * Assistant read failed and a fallback was used, the run then rejects, so the scheduler tries
   * again soon (R26) instead of keeping the fallback values until the next day.
   */
  async run(): Promise<void> {
    this.haReadFailed = false;
    await this.calculate();
    if (this.haReadFailed) {
      throw new Error('Home Assistant reads failed, so the estimate used fallback data');
    }
  }

  private async calculate(): Promise<void> {
    const { store, config, log } = this.options;
    const { timeZone, currency, latitude, longitude, unitSystem } = config();
    const nowMs = this.options.now();
    const today = localDate(nowMs, timeZone);
    const data = store.data;

    const firstBillYear = data.bills.reduce(
      (year, bill) => Math.min(year, yearOf(bill.start)),
      yearOf(today),
    );
    const weather = await refreshWeather({
      cache: data.weather,
      latitude,
      longitude,
      today,
      firstYear: Math.min(yearOf(today) - data.settings.normalsYears, firstBillYear),
      nowMs,
      fetch: this.options.fetch,
      log,
    });
    await store.update((current) => ({ ...current, weather }));

    const sensors = await this.sensorData(data, nowMs, timeZone, unitSystem);
    const result = computeEstimate(
      {
        nowMs,
        timeZone,
        unitSystem,
        settings: data.settings,
        bills: data.bills,
        priceChanges: data.priceChanges,
        override: data.override,
        weather,
        sensors,
        lastBillErrorPct: lastBillErrorPct(data.bills, data.projections),
      },
      this.logOnce,
    );
    const { view, cycle, billFits } = result;
    this.billEstimates = walkForwardEstimates(billFits, data.settings.nonHeatingSharePct);
    if (view.available && cycle !== null) {
      const projection = {
        date: today,
        value: view.central,
        cycleStart: cycle.start,
        cycleEnd: cycle.end,
      };
      await store.update((current) => ({
        ...current,
        projections: recordProjection(current.projections, projection),
      }));
    }
    this.view = view;
    await this.options.publisher.publish(view, {
      currency,
      hasLimit: data.settings.costLimit !== null,
    });
  }

  /**
   * Reads every range of days in its own requests of at most MAX_REQUEST_DAYS days. A failed
   * request is logged once per run and leaves its days without data, so they use the next source.
   */
  private async readRanges(
    what: string,
    ranges: readonly DateRange[],
    nowMs: number,
    timeZone: string,
    read: (startMs: number, endMs: number) => Promise<Map<string, HourlyPoint[]>>,
  ): Promise<SeriesCollector> {
    const collector = new SeriesCollector();
    let failures = 0;
    let lastError: unknown = null;
    for (const range of ranges) {
      const startMs = startOfLocalDay(range.start, timeZone);
      const endMs = Math.min(startOfLocalDay(addDays(range.end, 1), timeZone), nowMs);
      try {
        collector.add(await read(startMs, endMs));
      } catch (error) {
        failures++;
        lastError = error;
        this.haReadFailed = true;
      }
    }
    if (failures > 0) {
      this.options.log(
        `Reading ${what} from Home Assistant failed for ${failures} of ${ranges.length} ` +
          `requests (${String(lastError)}); those days use the next data source.`,
      );
    }
    return collector;
  }

  /**
   * Reads the sensor and thermostat history for the days the estimate needs: each bill's days and
   * the current cycle up to today, never the gaps between them.
   */
  private async sensorData(
    data: Readonly<StoreData>,
    nowMs: number,
    timeZone: string,
    unit: HaConfig['unitSystem'],
  ): Promise<SensorData> {
    const { ha, log } = this.options;
    const settings: Settings = data.settings;
    const empty: SensorData = {
      outdoorHourly: settings.outdoorSensor === null ? null : {},
      indoorDaily: {},
      thermostatDaily: {},
      currentTargets: [],
    };
    if (data.bills.length === 0) return empty;
    const today = localDate(nowMs, timeZone);
    const cycle = currentCycle({
      lastBillEnd: latestBill(data.bills)?.end ?? null,
      cycleStartDay: settings.cycleStartDay,
      override: data.override,
      today,
    });
    const neededDays = new Set<IsoDate>();
    const periods = [...data.bills, ...(cycle === null ? [] : [cycle])];
    for (const period of periods) {
      for (const day of eachDay(period.start, minDate(period.end, today))) neededDays.add(day);
    }

    const sensorIds = [
      ...(settings.outdoorSensor ? [settings.outdoorSensor] : []),
      ...settings.indoorSensors,
    ];
    const hourly =
      sensorIds.length === 0
        ? new SeriesCollector()
        : await this.readRanges(
            'the sensor history',
            requestRanges(neededDays),
            nowMs,
            timeZone,
            (start, end) => ha.hourlyMeans(sensorIds, start, end, unit),
          );
    const outdoorHourly =
      settings.outdoorSensor === null
        ? null
        : groupByLocalDay(hourly.get(settings.outdoorSensor), timeZone);
    const indoor = new Map(settings.indoorSensors.map((id) => [id, hourly.get(id)]));

    // Thermostat daily means: the add-on's own record first, then what HA's recorder still has.
    // HA is asked only for the needed days the record lacks; the recorder may still hold days
    // older than the record's 90 days (R35).
    const recorded = new Map<string, Record<IsoDate, number>>(
      settings.thermostats.map((id) => [id, {}]),
    );
    for (const entry of data.thermostatRecord) {
      const days = recorded.get(entry.entityId);
      if (days !== undefined) days[entry.date] = entry.meanC;
    }
    const coveredByRecord = (day: IsoDate) =>
      day !== today && settings.thermostats.every((id) => recorded.get(id)?.[day] !== undefined);
    const targetDays = [...neededDays].filter((day) => !coveredByRecord(day));
    const targets =
      settings.thermostats.length === 0
        ? new SeriesCollector()
        : await this.readRanges(
            'the thermostat history',
            requestRanges(targetDays),
            nowMs,
            timeZone,
            (start, end) => ha.targetHourlyMeans(settings.thermostats, start, end, unit),
          );
    const thermostatDaily: Record<IsoDate, number[]> = {};
    for (const id of settings.thermostats) {
      const fromHa = dailyMeans(targets.get(id), timeZone);
      for (const [day, value] of Object.entries({ ...fromHa, ...recorded.get(id) })) {
        (thermostatDaily[day] ??= []).push(value);
      }
    }

    let currentTargets: number[] = [];
    try {
      currentTargets = await ha.currentTargets(settings.thermostats, unit);
    } catch (error) {
      this.haReadFailed = true;
      log(
        `Reading the current thermostat targets from Home Assistant failed (${String(error)}); ` +
          'forecast and normal days use the schedule mean.',
      );
    }

    return {
      outdoorHourly,
      indoorDaily: dailyMeansByDay(indoor, timeZone),
      thermostatDaily,
      currentTargets,
    };
  }
}
