/** Reading and writing values with SI prefixes, the way they are printed on parts. */

const PREFIX: Record<string, number> = {
  p: 1e-12,
  n: 1e-9,
  u: 1e-6,
  µ: 1e-6,
  μ: 1e-6,
  m: 1e-3,
  '': 1,
  k: 1e3,
  K: 1e3,
  M: 1e6,
};

/**
 * Parses "220", "220R", "4.7k", "4k7", "2M2", "470u", "470µF", "9 V", "0.25W".
 * The unit letter, if any, is ignored. Returns NaN when the text is not a value.
 */
export function parseValue(text: string): number {
  const t = text
    .trim()
    .replace(/\s+/g, '')
    .replace(/(ohms?|Ω|[VAFW]|[vafw])$/u, '');
  if (!t) return NaN;
  // "220R" is how resistor lists write 220 Ω.
  if (/^\d+(?:\.\d+)?R$/u.test(t)) return Number(t.slice(0, -1));
  // Resistor code: a prefix letter standing for the decimal point, as in 4k7 or 2R2.
  const code = /^(\d+)([pnuµμmkKMR])(\d+)$/u.exec(t);
  if (code) {
    const [, whole, p, frac] = code as unknown as [string, string, string, string];
    return Number(`${whole}.${frac}`) * (p === 'R' ? 1 : PREFIX[p]!);
  }
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)([pnuµμmkKM]?)$/iu.exec(t);
  if (!m) return NaN;
  const [, num, p] = m as unknown as [string, string, string];
  // 'M' is mega and 'm' milli; the case-insensitive match above must not confuse them.
  return Number(num) * (PREFIX[p] ?? 1);
}

/** Formats a value with an SI prefix and three significant figures: 4700 → "4.7 k". */
export function siPrefix(v: number): string {
  if (v === 0 || !Number.isFinite(v)) return '0 ';
  const a = Math.abs(v);
  const steps: [number, string][] = [
    [1e6, 'M'],
    [1e3, 'k'],
    [1, ''],
    [1e-3, 'm'],
    [1e-6, 'µ'],
    [1e-9, 'n'],
  ];
  for (const [f, p] of steps) {
    if (a >= f * 0.9995) return `${Number((v / f).toPrecision(3))} ${p}`;
  }
  return `${Number((v / 1e-12).toPrecision(3))} p`;
}

export const ohms = (r: number): string => `${siPrefix(r)}Ω`;
export const farads = (c: number): string => `${siPrefix(c)}F`;
export const volts = (v: number): string => `${siPrefix(v)}V`;
export const amps = (i: number): string => (Math.abs(i) < 1e-9 ? '0 A' : `${siPrefix(i)}A`);
export const watts = (p: number): string => (Math.abs(p) < 1e-9 ? '0 W' : `${siPrefix(p)}W`);
