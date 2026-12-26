/**
 * Device models and their default values.
 *
 * Every number here is either a physical constant, a published SPICE model, or
 * a typical datasheet value for a common hobby part. The README and
 * docs/SOLVER.md list where each comes from.
 */

import type { LedColour } from './types';

/** Boltzmann constant × 298.15 K / elementary charge: the thermal voltage at 25 °C, volts. */
export const THERMAL_VOLTAGE = (1.380649e-23 * 298.15) / 1.602176634e-19;

/** Conductance SPICE puts across every junction and from every node to ground, siemens. */
export const GMIN = 1e-12;

export interface JunctionModel {
  /** Saturation current, amps. */
  is: number;
  /** Emission coefficient. */
  n: number;
  /** Series resistance, ohms. */
  rs: number;
}

/**
 * 1N4148 small-signal silicon diode. These are the parameters of the widely
 * used SPICE model (IS=2.52n RS=0.568 N=1.752).
 */
export const DIODE_1N4148: JunctionModel = { is: 2.52e-9, n: 1.752, rs: 0.568 };

export interface LedModel extends JunctionModel {
  colour: LedColour;
  /** Typical forward voltage at 20 mA, volts. */
  forwardVoltage: number;
  /** Peak wavelength, nanometres (the white LED's figure is its blue pump). */
  wavelength: number;
  /** Display colour of the light. */
  rgb: readonly [number, number, number];
}

/** Rated continuous current of a 5 mm indicator LED, amps. */
export const LED_RATED_CURRENT = 0.02;
/** Absolute maximum continuous current; above it the LED overheats. */
export const LED_MAX_CURRENT = 0.03;
/** Reverse voltage an LED is rated to withstand. */
export const LED_MAX_REVERSE = 5;

/**
 * Typical 5 mm indicator LEDs. Forward voltage at 20 mA is the datasheet
 * "typical" figure for each chemistry (AlGaInP red and yellow, GaP green,
 * InGaN blue and white); the emission coefficient and series resistance give
 * the usual slope of their I–V curves. Real parts vary by about ±0.2 V.
 */
const LED_SPECS: Record<LedColour, { vf: number; n: number; rs: number; nm: number; rgb: [number, number, number] }> = {
  red: { vf: 2.0, n: 1.9, rs: 6, nm: 630, rgb: [255, 48, 36] },
  yellow: { vf: 2.05, n: 2.0, rs: 7, nm: 590, rgb: [255, 200, 30] },
  green: { vf: 2.2, n: 2.2, rs: 8, nm: 568, rgb: [70, 255, 90] },
  blue: { vf: 3.2, n: 2.8, rs: 12, nm: 470, rgb: [60, 120, 255] },
  white: { vf: 3.2, n: 2.8, rs: 12, nm: 455, rgb: [235, 240, 255] },
};

/** Saturation current that puts the forward voltage at `vf` when the current is `i`. */
export function saturationCurrentFor(vf: number, i: number, n: number, rs: number): number {
  return i / Math.expm1((vf - i * rs) / (n * THERMAL_VOLTAGE));
}

export function ledModel(colour: LedColour): LedModel {
  const s = LED_SPECS[colour];
  return {
    colour,
    is: saturationCurrentFor(s.vf, LED_RATED_CURRENT, s.n, s.rs),
    n: s.n,
    rs: s.rs,
    forwardVoltage: s.vf,
    wavelength: s.nm,
    rgb: s.rgb,
  };
}

export const LED_COLOURS: readonly LedColour[] = ['red', 'yellow', 'green', 'blue', 'white'];

/**
 * Small tungsten lamp.
 *
 * A filament's resistance rises as it heats. Near its rating a lamp's current
 * goes roughly as V^0.55, so its resistance goes as V^0.45; cold, it is about a
 * tenth of its hot resistance. The model joins the two:
 *   R(V) = Rcold + (Rhot − Rcold)·(|V|/Vrated)^0.45,
 * which gives exactly the rated current at the rated voltage, is smooth, and
 * has a positive slope everywhere (so Newton's method is well behaved).
 */
export const LAMP_EXPONENT = 0.45;
export const LAMP_COLD_RATIO = 0.1;

export function lampResistance(v: number, ratedVoltage: number, ratedCurrent: number): number {
  const hot = ratedVoltage / ratedCurrent;
  const cold = hot * LAMP_COLD_RATIO;
  return cold + (hot - cold) * Math.pow(Math.abs(v) / ratedVoltage, LAMP_EXPONENT);
}

/** Lamp current and its derivative dI/dV at voltage v. */
export function lampCurrent(v: number, ratedVoltage: number, ratedCurrent: number): { i: number; g: number } {
  const hot = ratedVoltage / ratedCurrent;
  const cold = hot * LAMP_COLD_RATIO;
  const x = Math.pow(Math.abs(v) / ratedVoltage, LAMP_EXPONENT);
  const r = cold + (hot - cold) * x;
  // dI/dV = (R − V·dR/dV)/R², and V·dR/dV = 0.45·(Rhot − Rcold)·x.
  const g = (r - LAMP_EXPONENT * (hot - cold) * x) / (r * r);
  return { i: v / r, g };
}

/**
 * Light output of a tungsten lamp relative to its rated output. Lumens go as
 * roughly V^3.4 (the usual lamp-engineering rule of thumb).
 */
export function lampBrightness(v: number, ratedVoltage: number): number {
  return Math.pow(Math.abs(v) / ratedVoltage, 3.4);
}

/** A fresh AA alkaline cell. */
export const CELL_VOLTAGE = 1.5;
export const CELL_INTERNAL_RESISTANCE = 0.15;

/** A typical MES torch bulb from a school kit: 2.5 V, 0.3 A. */
export const DEFAULT_LAMP = { ratedVoltage: 2.5, ratedCurrent: 0.3 } as const;

export const DEFAULT_RESISTANCE = 220;
export const DEFAULT_POWER_RATING = 0.25;
export const DEFAULT_CAPACITANCE = 470e-6;

/** Current above which a cell is being shorted or badly overloaded, amps. */
export const CELL_OVERLOAD_CURRENT = 2;
