import type { EstimateView } from '../../src/shared/api.js';

export const AVAILABLE_VIEW: Extract<EstimateView, { available: true }> = {
  available: true,
  central: 2308.82,
  mild: 2100.5,
  cold: 2500.25,
  costSoFar: 594.86,
  setpointMinusChange: -86.14,
  setpointPlusChange: 86.14,
  overLimit: true,
  attributes: {
    cycle_start: '2026-12-01',
    cycle_end: '2026-12-31',
    measured_days: 8,
    forecast_days: 7,
    normal_days: 16,
    model: 'share',
    last_calculated: '2026-12-08T12:00:00+02:00',
    status: 'ok',
    reason: null,
  },
};

export const UNAVAILABLE_VIEW: EstimateView = {
  available: false,
  reason: 'no_bills',
  lastCalculated: '2026-12-08T12:00:00+02:00',
};
