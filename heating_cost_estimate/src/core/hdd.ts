/** Degree-days of a day (Definitions). */

/**
 * 0 if the outdoor mean is at or above the heating-off threshold H; otherwise
 * max(0, (T_in − G) − T_out). All values in °C.
 */
export function degreeDays(
  indoorC: number,
  outdoorC: number,
  gainsOffsetC: number,
  heatingOffC: number,
) {
  if (outdoorC >= heatingOffC) return 0;
  return Math.max(0, indoorC - gainsOffsetC - outdoorC);
}
