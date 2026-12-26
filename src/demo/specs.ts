/**
 * The sample drawings bundled with the app. Each is drawn by the same
 * hand-drawing generator the recogniser is tested with, from a fixed seed,
 * and comes with the part values that make it tell its story.
 */

import { pt, type Point } from '../vision/geometry';
import type { PartSettings } from '../vision/netlist';
import { INKS, type PhotoOptions } from '../synth/photo';
import type { Run } from '../synth/schematic';

export interface SampleSpec {
  id: string;
  title: string;
  /** One sentence on what to try. */
  blurb: string;
  seed: number;
  nodes: Record<string, Point>;
  runs: Run[];
  junctions: string[];
  /** Settings for the symbols in the order they are placed (run by run). */
  settings: Partial<PartSettings>[];
  photo: Partial<PhotoOptions>;
}

const ladder = (xs: number[], top: number, bottom: number): Record<string, Point> => {
  const out: Record<string, Point> = {};
  xs.forEach((x, i) => {
    out[`T${i}`] = pt(x, top);
    out[`B${i}`] = pt(x, bottom);
  });
  return out;
};

export const SAMPLE_SPECS: SampleSpec[] = [
  {
    id: 'led',
    title: 'An LED and its resistor',
    blurb: 'The resistor limits the current to what the LED can take. Tap it and try a smaller value.',
    seed: 11,
    nodes: { TL: pt(42, 34), TR: pt(168, 34), BR: pt(168, 114), BL: pt(42, 114) },
    runs: [
      { from: 'BL', to: 'TL', kinds: [{ kind: 'cell', cells: 3, forward: false }] },
      { from: 'TL', to: 'TR', kinds: [{ kind: 'resistor', style: 'zigzag' }] },
      { from: 'TR', to: 'BR', kinds: [{ kind: 'led', forward: true }] },
      { from: 'BR', to: 'BL', kinds: [] },
    ],
    junctions: [],
    settings: [
      { kind: 'cell', emf: 4.5 },
      { kind: 'resistor', resistance: 150 },
      { kind: 'led', colour: 'red' },
    ],
    photo: {
      ink: INKS[0]!,
      penWidth: 0.6,
      tilt: 0.04,
      rotation: -0.03,
      lighting: 0.25,
      shadow: 0,
      blur: 0.7,
      noise: 2.5,
    },
  },
  {
    id: 'parallel',
    title: 'Two lamps and a switch',
    blurb: 'The switch is open. Tap it to close the circuit and light both lamps.',
    seed: 23,
    nodes: ladder([38, 108, 172], 32, 116),
    runs: [
      { from: 'B0', to: 'T0', kinds: [{ kind: 'cell', cells: 2, forward: false }] },
      { from: 'T0', to: 'T1', kinds: [{ kind: 'switch' }] },
      { from: 'B1', to: 'B0', kinds: [] },
      { from: 'T1', to: 'T2', kinds: [] },
      { from: 'B2', to: 'B1', kinds: [] },
      { from: 'T1', to: 'B1', kinds: ['lamp'] },
      { from: 'T2', to: 'B2', kinds: ['lamp'] },
    ],
    junctions: ['T1', 'B1'],
    settings: [{ kind: 'cell', emf: 3 }, { kind: 'switch', closed: false }, { kind: 'lamp' }, { kind: 'lamp' }],
    photo: {
      ink: INKS[1]!,
      penWidth: 0.55,
      tilt: 0.05,
      rotation: 0.04,
      lighting: 0.3,
      shadow: 0.18,
      blur: 0.8,
      noise: 3,
    },
  },
  {
    id: 'short',
    title: 'A short circuit',
    blurb:
      'The middle wire gives the current a path with no resistance, so the lamp stays dark and the cell overheats.',
    seed: 37,
    nodes: ladder([45, 110, 168], 36, 112),
    runs: [
      { from: 'B0', to: 'T0', kinds: [{ kind: 'cell', cells: 1, forward: false }] },
      { from: 'T0', to: 'T1', kinds: [] },
      { from: 'B1', to: 'B0', kinds: [] },
      { from: 'T1', to: 'T2', kinds: [] },
      { from: 'B2', to: 'B1', kinds: [] },
      { from: 'T1', to: 'B1', kinds: [] },
      { from: 'T2', to: 'B2', kinds: ['lamp'] },
    ],
    junctions: ['T1', 'B1'],
    settings: [{ kind: 'cell', emf: 1.5 }, { kind: 'lamp' }],
    photo: {
      ink: INKS[3]!,
      penWidth: 0.5,
      tilt: 0.03,
      rotation: 0.02,
      lighting: 0.2,
      shadow: 0,
      blur: 0.6,
      noise: 2.5,
    },
  },
  {
    id: 'timer',
    title: 'A capacitor keeps the light on',
    blurb: 'Open the switch: the capacitor goes on feeding the LED, which fades over about two seconds.',
    seed: 41,
    nodes: ladder([30, 112, 180], 30, 118),
    runs: [
      { from: 'B0', to: 'T0', kinds: [{ kind: 'cell', cells: 3, forward: false }] },
      { from: 'T0', to: 'T1', kinds: [{ kind: 'switch' }, { kind: 'resistor', style: 'box' }] },
      { from: 'B1', to: 'B0', kinds: [] },
      { from: 'T1', to: 'T2', kinds: [] },
      { from: 'B2', to: 'B1', kinds: [] },
      { from: 'T1', to: 'B1', kinds: ['capacitor'] },
      {
        from: 'T2',
        to: 'B2',
        kinds: [
          { kind: 'resistor', style: 'zigzag' },
          { kind: 'led', forward: true },
        ],
      },
    ],
    junctions: ['T1', 'B1'],
    settings: [
      { kind: 'cell', emf: 4.5 },
      { kind: 'switch', closed: true },
      { kind: 'resistor', resistance: 47 },
      { kind: 'capacitor', capacitance: 4700e-6 },
      { kind: 'resistor', resistance: 220 },
      { kind: 'led', colour: 'green' },
    ],
    photo: { ink: INKS[0]!, penWidth: 0.6, tilt: 0.06, rotation: -0.05, lighting: 0.3, shadow: 0, blur: 0.8, noise: 3 },
  },
  {
    id: 'series',
    title: 'Three lamps in a row',
    blurb: 'In series the lamps share the battery’s voltage and each glows dimly. Change the battery to 9 V.',
    seed: 53,
    nodes: { TL: pt(40, 38), TR: pt(172, 38), BR: pt(172, 112), BL: pt(40, 112) },
    runs: [
      { from: 'BL', to: 'TL', kinds: [{ kind: 'cell', cells: 2, forward: false }] },
      { from: 'TL', to: 'TR', kinds: ['lamp', 'lamp'] },
      { from: 'TR', to: 'BR', kinds: ['lamp'] },
      { from: 'BR', to: 'BL', kinds: [] },
    ],
    junctions: [],
    settings: [{ kind: 'cell', emf: 3 }, { kind: 'lamp' }, { kind: 'lamp' }, { kind: 'lamp' }],
    photo: { ink: INKS[2]!, penWidth: 0.5, tilt: 0.05, rotation: 0.05, lighting: 0.2, shadow: 0, blur: 0.7, noise: 3 },
  },
  {
    id: 'polarity',
    title: 'Which LED lights?',
    blurb: 'Current only passes an LED one way. The right-hand LED is drawn backwards; tap it and flip it.',
    seed: 67,
    nodes: ladder([36, 110, 176], 32, 116),
    runs: [
      { from: 'B0', to: 'T0', kinds: [{ kind: 'cell', cells: 3, forward: false }] },
      { from: 'T0', to: 'T1', kinds: [] },
      { from: 'B1', to: 'B0', kinds: [] },
      { from: 'T1', to: 'T2', kinds: [] },
      { from: 'B2', to: 'B1', kinds: [] },
      {
        from: 'T1',
        to: 'B1',
        kinds: [
          { kind: 'resistor', style: 'box' },
          { kind: 'led', forward: true },
        ],
      },
      {
        from: 'T2',
        to: 'B2',
        kinds: [
          { kind: 'resistor', style: 'box' },
          { kind: 'led', forward: false },
        ],
      },
    ],
    junctions: ['T1', 'B1'],
    settings: [
      { kind: 'cell', emf: 4.5 },
      { kind: 'resistor', resistance: 150 },
      { kind: 'led', colour: 'yellow' },
      { kind: 'resistor', resistance: 150 },
      { kind: 'led', colour: 'green' },
    ],
    photo: {
      ink: INKS[1]!,
      penWidth: 0.55,
      tilt: 0.04,
      rotation: 0.03,
      lighting: 0.25,
      shadow: 0.15,
      blur: 0.7,
      noise: 2.5,
    },
  },
];
