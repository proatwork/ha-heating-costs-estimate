/** Domain types used by src/core and src/io. API-facing types live in src/shared/api.ts. */
export type {
  Bill,
  BillInput,
  IsoDate,
  ModelKind,
  PriceChange,
  PriceChangeInput,
  ScheduleBlock,
  Settings,
  UnitSystem,
} from '../shared/api.js';
import type { Bill, IsoDate } from '../shared/api.js';

/** Bills plus the cycle end override: the state that bill operations change together (R17). */
export interface BillState {
  bills: Bill[];
  override: IsoDate | null;
}

/** Which data a day of the current cycle uses (Definitions: day source). */
export type DaySource = 'measured' | 'forecast' | 'normal';

/** Logger injected into core functions that must log (R11, R32). */
export type LogFn = (message: string) => void;
