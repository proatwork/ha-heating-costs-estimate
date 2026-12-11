// R38 / AC49: absolute temperatures and differences convert differently.
import { describe, expect, it } from 'vitest';
import {
  absoluteFromC,
  absoluteToC,
  differenceFromC,
  differenceToC,
  oneDegreeC,
} from '../src/shared/units.js';

describe('temperature units', () => {
  it('converts absolute values with the 32 °F offset', () => {
    expect(absoluteFromC(15, 'imperial')).toBeCloseTo(59, 9);
    expect(absoluteToC(69.8, 'imperial')).toBeCloseTo(21, 9);
    expect(absoluteToC(21, 'metric')).toBe(21);
  });

  it('converts differences without the offset', () => {
    expect(differenceFromC(2, 'imperial')).toBeCloseTo(3.6, 9);
    expect(differenceToC(3.6, 'imperial')).toBeCloseTo(2, 9);
    expect(differenceToC(5, 'metric')).toBe(5);
  });

  it('gives a 1 °F step of 0.56 °C on imperial installs', () => {
    expect(oneDegreeC('imperial')).toBeCloseTo(0.5556, 4);
    expect(oneDegreeC('metric')).toBe(1);
  });
});
