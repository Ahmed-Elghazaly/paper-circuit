/**
 * Plain-language warnings about a solved circuit: short circuits, parts that
 * would be damaged, batteries pushed backwards, and loops that never close.
 */

import { CELL_OVERLOAD_CURRENT, LED_MAX_CURRENT, LED_MAX_REVERSE, LED_RATED_CURRENT, ledModel } from './models';
import { solveDC } from './solver';
import { findNets, idealEdges, idealPath } from './topology';
import type { Circuit, LedPart, Part, Solution } from './types';

export type Severity = 'danger' | 'warning' | 'info';

export interface Warning {
  severity: Severity;
  /** Short headline. */
  title: string;
  /** One or two sentences: what happens and what to change. */
  detail: string;
  /** Parts and wires to highlight. */
  partIds: string[];
  wireIds: string[];
}

/** The E12 series of preferred resistor values, one decade. */
export const E12 = [1.0, 1.2, 1.5, 1.8, 2.2, 2.7, 3.3, 3.9, 4.7, 5.6, 6.8, 8.2];

/** The smallest E12 value at or above r. */
export function nextE12(r: number): number {
  if (!(r > 0)) return 0;
  const decade = Math.pow(10, Math.floor(Math.log10(r)));
  for (const m of E12) if (m * decade >= r * (1 - 1e-9)) return round3(m * decade);
  return round3(10 * decade);
}

function round3(x: number): number {
  return Number(x.toPrecision(3));
}

export function formatOhms(r: number): string {
  if (r >= 1e6) return `${round3(r / 1e6)} MΩ`;
  if (r >= 1e3) return `${round3(r / 1e3)} kΩ`;
  return `${round3(r)} Ω`;
}

export function formatAmps(i: number): string {
  const a = Math.abs(i);
  if (a >= 1) return `${a.toFixed(2)} A`;
  if (a >= 1e-3) return `${(a * 1e3).toPrecision(3)} mA`;
  if (a >= 1e-6) return `${(a * 1e6).toPrecision(3)} µA`;
  return '0 A';
}

export function formatVolts(v: number): string {
  const a = Math.abs(v);
  if (a >= 1) return `${v.toFixed(2)} V`;
  if (a >= 1e-3) return `${(v * 1e3).toPrecision(3)} mV`;
  return '0 V';
}

export function formatWatts(p: number): string {
  const a = Math.abs(p);
  if (a >= 1) return `${a.toFixed(2)} W`;
  if (a >= 1e-3) return `${(a * 1e3).toPrecision(3)} mW`;
  return `${(a * 1e6).toPrecision(3)} µW`;
}

/**
 * The resistor to add in series with an LED to bring it to its rated 20 mA,
 * from the Thévenin equivalent of the rest of the circuit as the LED sees it:
 * R = (Voc − Vf)/20 mA − Rth. Exact when the rest of the circuit is linear;
 * a close estimate otherwise. Null when the circuit cannot push 20 mA.
 */
export function seriesResistorFor(circuit: Circuit, led: LedPart): number | null {
  const others = circuit.parts.filter((p) => p.id !== led.id);
  const open = solveDC({ ...circuit, parts: others });
  const voc = open.pointVoltage[led.a]! - open.pointVoltage[led.b]!;
  // Short the LED's terminals with a wire to find the short-circuit current.
  const shorted = solveDC({
    ...circuit,
    parts: others,
    wires: [...circuit.wires, { id: '__probe', a: led.a, b: led.b, length: 1 }],
  });
  const isc = shorted.wireCurrent.get('__probe') ?? 0;
  const m = ledModel(led.colour);
  if (!(voc > m.forwardVoltage) || !(isc > 0)) return null;
  const rth = voc / isc;
  const needed = (voc - m.forwardVoltage) / LED_RATED_CURRENT - rth;
  return needed > 0 ? needed : null;
}

function label(p: Part): string {
  switch (p.kind) {
    case 'cell':
      return p.cells > 1 ? 'the battery' : 'the cell';
    case 'led':
      return `the ${p.colour} LED`;
    default:
      return `the ${p.kind}`;
  }
}

export function diagnose(circuit: Circuit, solution: Solution): Warning[] {
  const warnings: Warning[] = [];
  const edges = idealEdges(circuit);
  const nets = findNets(circuit, edges);
  const cells = circuit.parts.filter((p) => p.kind === 'cell');

  for (const cell of cells) {
    const r = solution.parts.get(cell.id)!;
    if (nets.pointNet[cell.a] === nets.pointNet[cell.b]) {
      const path = idealPath(circuit.pointCount, edges, cell.a, cell.b) ?? [];
      warnings.push({
        severity: 'danger',
        title: 'Short circuit',
        detail: `Wires join both ends of ${label(cell)} with nothing in between, so ${formatAmps(r.current)} flows and it heats up fast. Put a resistor, lamp or LED in that path.`,
        partIds: [cell.id, ...path.filter((e) => circuit.parts.some((p) => p.id === e.id)).map((e) => e.id)],
        wireIds: path.map((e) => e.id).filter((id) => circuit.wires.some((w) => w.id === id)),
      });
    } else if (Math.abs(r.current) > CELL_OVERLOAD_CURRENT * Math.max(1, cell.cells / 2)) {
      warnings.push({
        severity: 'danger',
        title: 'Almost a short circuit',
        detail: `${capitalise(label(cell))} is delivering ${formatAmps(r.current)}, far more than it can supply for long. Add more resistance to the circuit.`,
        partIds: [cell.id],
        wireIds: [],
      });
    } else if (r.current > 1e-3) {
      warnings.push({
        severity: 'warning',
        title: 'A battery is being pushed backwards',
        detail: `Another source is forcing ${formatAmps(r.current)} backwards through ${label(cell)}. Ordinary batteries can leak or burst when charged; turn it round or remove one.`,
        partIds: [cell.id],
        wireIds: [],
      });
    }
  }

  for (const p of circuit.parts) {
    const r = solution.parts.get(p.id)!;
    if (p.kind === 'led') {
      if (r.current > LED_MAX_CURRENT) {
        const add = seriesResistorFor(circuit, p);
        warnings.push({
          severity: 'danger',
          title: 'The LED will burn out',
          detail:
            `${capitalise(label(p))} carries ${formatAmps(r.current)}; it is made for ${formatAmps(LED_RATED_CURRENT)}.` +
            (add
              ? ` Add a ${formatOhms(nextE12(add))} resistor in series with it.`
              : ' Add a resistor in series with it.'),
          partIds: [p.id],
          wireIds: [],
        });
      } else if (-r.voltage > LED_MAX_REVERSE) {
        warnings.push({
          severity: 'warning',
          title: 'An LED is reversed past its limit',
          detail: `${capitalise(label(p))} has ${formatVolts(-r.voltage)} across it backwards; LEDs are rated for ${LED_MAX_REVERSE} V. Turn it round.`,
          partIds: [p.id],
          wireIds: [],
        });
      } else if (r.voltage < -0.5) {
        warnings.push({
          severity: 'info',
          title: 'An LED is the wrong way round',
          detail: `${capitalise(label(p))} is the wrong way round, so it stays dark. Current only passes an LED from the triangle's flat side towards the bar.`,
          partIds: [p.id],
          wireIds: [],
        });
      } else if (r.current > 0 && r.current < 2e-4 && r.voltage > 0.5 * ledModel(p.colour).forwardVoltage) {
        warnings.push({
          severity: 'info',
          title: 'An LED is too dim to see',
          detail: `${capitalise(label(p))} gets only ${formatAmps(r.current)}. It needs about ${ledModel(p.colour).forwardVoltage.toFixed(1)} V to light; try a smaller resistor or more cells.`,
          partIds: [p.id],
          wireIds: [],
        });
      }
    } else if (p.kind === 'lamp') {
      if (Math.abs(r.voltage) > 1.3 * p.ratedVoltage) {
        warnings.push({
          severity: 'danger',
          title: 'The lamp will blow',
          detail: `It has ${formatVolts(Math.abs(r.voltage))} across it and is rated ${p.ratedVoltage} V. The filament will melt.`,
          partIds: [p.id],
          wireIds: [],
        });
      }
    } else if (p.kind === 'resistor') {
      if (Math.abs(r.power) > p.powerRating) {
        warnings.push({
          severity: 'warning',
          title: 'A resistor will overheat',
          detail: `A ${formatOhms(p.resistance)} resistor is turning ${formatWatts(r.power)} into heat; a ${p.powerRating} W resistor will scorch. Use a bigger resistance or a higher power rating.`,
          partIds: [p.id],
          wireIds: [],
        });
      }
    }
  }

  // "No current" only when nothing at all flows: a charged capacitor can still drive a current with the battery cut off.
  if (cells.length > 0 && circuit.parts.every((p) => Math.abs(solution.parts.get(p.id)!.current) < 1e-7)) {
    const open = circuit.parts.filter((p) => p.kind === 'switch' && !p.closed);
    // A diode or LED turned the wrong way blocks the loop too.
    const blocking = circuit.parts.filter(
      (p) => (p.kind === 'diode' || p.kind === 'led') && solution.parts.get(p.id)!.voltage < -0.5,
    );
    const ledWarned = blocking.some((p) => p.kind === 'led');
    if (!ledWarned || open.length) {
      const diode = blocking.find((p) => p.kind === 'diode');
      warnings.push({
        severity: 'info',
        title: 'No current flows',
        detail: open.length
          ? 'A switch is open, so the loop is broken. Tap the switch to close it.'
          : diode
            ? "The diode is the wrong way round, so it blocks the loop. Current only passes a diode from the triangle's flat side towards the bar; turn it round."
            : 'There is no complete loop from one end of the battery back to the other.',
        partIds: open.length ? open.map((p) => p.id) : diode ? [diode.id] : [],
        wireIds: [],
      });
    }
  }
  if (cells.length === 0 && circuit.parts.length > 0) {
    warnings.push({
      severity: 'info',
      title: 'No battery',
      detail: 'Nothing drives a current. Draw a cell (a long and a short line) somewhere in the loop.',
      partIds: [],
      wireIds: [],
    });
  }
  return warnings;
}

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
