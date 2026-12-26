/**
 * The circuit as the solver sees it.
 *
 * A circuit is a set of numbered connection points joined by ideal wires and by
 * components. Points that ideal wires (and closed switches) join form one
 * electrical node, a "net". Each component has two terminals, `a` and `b`; for
 * polarised parts `a` is the positive terminal of a cell and the anode of a
 * diode or LED.
 */

export type LedColour = 'red' | 'yellow' | 'green' | 'blue' | 'white';

export type ComponentKind = 'cell' | 'resistor' | 'lamp' | 'led' | 'diode' | 'switch' | 'capacitor';

interface Base {
  /** Stable id, kept when the user edits the part. */
  id: string;
  /** Terminal points. */
  a: number;
  b: number;
}

export interface CellPart extends Base {
  kind: 'cell';
  /** Open-circuit voltage, volts. */
  emf: number;
  /** Internal resistance, ohms (must be > 0). */
  internalResistance: number;
  /** Number of 1.5 V cells drawn, kept for display. */
  cells: number;
}

export interface ResistorPart extends Base {
  kind: 'resistor';
  resistance: number;
  /** Power rating, watts. */
  powerRating: number;
}

export interface LampPart extends Base {
  kind: 'lamp';
  ratedVoltage: number;
  ratedCurrent: number;
}

export interface LedPart extends Base {
  kind: 'led';
  colour: LedColour;
}

export interface DiodePart extends Base {
  kind: 'diode';
}

export interface SwitchPart extends Base {
  kind: 'switch';
  closed: boolean;
}

export interface CapacitorPart extends Base {
  kind: 'capacitor';
  /** Farads. */
  capacitance: number;
}

export type Part = CellPart | ResistorPart | LampPart | LedPart | DiodePart | SwitchPart | CapacitorPart;

/** An ideal wire between two points. Its length only matters for sharing current between parallel wires. */
export interface Wire {
  id: string;
  a: number;
  b: number;
  length: number;
}

export interface Circuit {
  /** Number of connection points; points are 0 … pointCount − 1. */
  pointCount: number;
  wires: Wire[];
  parts: Part[];
}

/** What the solver found for one component. Current flows from `a` to `b` inside the part. */
export interface PartResult {
  id: string;
  /** V(a) − V(b), volts. */
  voltage: number;
  /** Current from a to b through the part, amps. */
  current: number;
  /** Power taken by the part, watts (negative when it delivers power, as a cell does). */
  power: number;
}

export interface Solution {
  /** Voltage of every point, volts, relative to the lowest point of its connected part of the circuit. */
  pointVoltage: Float64Array;
  /** Net index of every point. */
  pointNet: Int32Array;
  parts: Map<string, PartResult>;
  /** Current along each wire, from its `a` end to its `b` end, amps. Closed switches are included by part id. */
  wireCurrent: Map<string, number>;
  /** Simulated time of this solution, seconds (0 for a DC operating point). */
  time: number;
  /** Newton iterations used (summed over the steps of a transient call). */
  iterations: number;
  converged: boolean;
}
