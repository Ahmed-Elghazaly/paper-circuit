/**
 * The page: start screen (photo, drawing pad or a sample), the busy state
 * while recognising, and the workspace where the circuit runs and every part
 * can be inspected and corrected.
 */

import { LED_COLOURS } from '../circuit/models';
import { formatAmps, formatVolts, type Warning } from '../circuit/diagnose';
import samples from '../demo/samples.json';
import { CircuitView, type Hit } from '../render/CircuitView';
import type { RGBAImage } from '../vision/raster';
import type { PartKind, Recognition } from '../vision/recognize';
import { recogniseAsync } from '../vision/run';
import { DrawingPad } from './pad';
import { Session, type SampleSymbol } from './session';
import { amps, farads, ohms, parseValue, volts, watts } from './units';

function $<T extends HTMLElement>(id: string, type: abstract new () => T): T {
  const el = document.getElementById(id);
  if (!(el instanceof type)) throw new Error(`#${id} missing`);
  return el;
}

const KIND_NAMES: Record<PartKind, string> = {
  cell: 'Battery',
  resistor: 'Resistor',
  lamp: 'Lamp',
  led: 'LED',
  diode: 'Diode',
  switch: 'Switch',
  capacitor: 'Capacitor',
};

const RESISTOR_PRESETS = [10, 47, 100, 150, 220, 330, 470, 1000, 4700, 10000];
const CAPACITOR_PRESETS = [100e-6, 470e-6, 1000e-6, 2200e-6, 4700e-6];
const BATTERY_PRESETS = [1.5, 3, 4.5, 6, 9];
const LAMP_PRESETS = [
  { ratedVoltage: 2.5, ratedCurrent: 0.3, label: '2.5 V 0.3 A' },
  { ratedVoltage: 3.5, ratedCurrent: 0.3, label: '3.5 V 0.3 A' },
  { ratedVoltage: 6, ratedCurrent: 0.06, label: '6 V 60 mA' },
];

interface SampleMeta {
  id: string;
  title: string;
  blurb: string;
  file: string;
  width: number;
  height: number;
  symbols: SampleSymbol[];
}

type Mode = 'inspect' | 'wire';

export class App {
  private view = new CircuitView($('view', HTMLCanvasElement));
  private pad = new DrawingPad($('pad-canvas', HTMLCanvasElement));
  private session: Session | null = null;
  private playing = true;
  private speed = 1;
  private mode: Mode = 'inspect';
  private last = 0;
  private sinceDom = 0;
  private blurb = '';
  /** The sample on screen, if one is. */
  private openId = '';

  start(): void {
    this.buildSamples();
    $('photo-input', HTMLInputElement).addEventListener('change', (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (file) void this.openFile(file);
      (e.target as HTMLInputElement).value = '';
    });
    $('open-pad', HTMLElement).addEventListener('click', () => {
      this.show('pad');
    });
    $('pad-undo', HTMLElement).addEventListener('click', () => {
      this.pad.undo();
    });
    $('pad-clear', HTMLElement).addEventListener('click', () => {
      this.pad.clear();
    });
    $('pad-back', HTMLElement).addEventListener('click', () => {
      this.show('start');
    });
    $('pad-run', HTMLElement).addEventListener('click', () => void this.recognisePad());
    this.pad.onChange = () => {
      $('pad-run', HTMLButtonElement).disabled = this.pad.empty;
    };
    $('pad-run', HTMLButtonElement).disabled = true;
    for (const b of document.querySelectorAll<HTMLButtonElement>('[data-pen]')) {
      b.addEventListener('click', () => {
        this.pad.penWidth = Number(b.dataset.pen);
        for (const o of document.querySelectorAll('[data-pen]')) o.setAttribute('aria-pressed', String(o === b));
      });
    }
    $('home', HTMLElement).addEventListener('click', () => {
      this.show('start');
    });
    $('play', HTMLElement).addEventListener('click', () => {
      this.setPlaying(!this.playing);
    });
    $('speed', HTMLSelectElement).addEventListener(
      'change',
      (e) => (this.speed = Number((e.target as HTMLSelectElement).value)),
    );
    $('opt-photo', HTMLInputElement).addEventListener(
      'change',
      (e) => (this.view.options.showPhoto = (e.target as HTMLInputElement).checked),
    );
    $('opt-labels', HTMLInputElement).addEventListener(
      'change',
      (e) => (this.view.options.labels = (e.target as HTMLInputElement).checked),
    );
    $('opt-electrons', HTMLInputElement).addEventListener(
      'change',
      (e) => (this.view.options.electrons = (e.target as HTMLInputElement).checked),
    );
    for (const b of document.querySelectorAll<HTMLButtonElement>('[data-mode]'))
      b.addEventListener('click', () => {
        this.setMode(b.dataset.mode as Mode);
      });
    const canvas = this.view.canvas;
    canvas.addEventListener('pointerdown', (e) => {
      this.tap(e);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!this.session || e.pointerType !== 'mouse') return;
      const hit = this.view.hitTest(this.view.toImage(e.clientX, e.clientY), this.view.tapReach());
      canvas.style.cursor = hit || this.mode === 'wire' ? 'pointer' : 'default';
    });
    window.addEventListener('resize', () => {
      this.pad.resize();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.select(null);
      if (e.key === ' ' && document.activeElement === document.body && this.session) {
        e.preventDefault();
        this.setPlaying(!this.playing);
      }
    });
    requestAnimationFrame((t) => {
      this.frame(t);
    });
    const fromHash = (): void => {
      const hash = location.hash.replace('#', '');
      if (hash.startsWith('sample=') && hash.slice(7) !== this.openId) void this.openSample(hash.slice(7));
    };
    window.addEventListener('hashchange', fromHash);
    fromHash();
  }

  private show(screen: 'start' | 'pad' | 'work'): void {
    $('start', HTMLElement).hidden = screen !== 'start';
    $('pad', HTMLElement).hidden = screen !== 'pad';
    $('work', HTMLElement).hidden = screen !== 'work';
    $('home', HTMLElement).hidden = screen === 'start';
    if (screen === 'pad')
      requestAnimationFrame(() => {
        this.pad.resize();
      });
    if (screen === 'start') {
      this.openId = '';
      history.replaceState(null, '', location.pathname + location.search);
    }
  }

  private buildSamples(): void {
    const list = $('samples', HTMLElement);
    for (const s of samples as SampleMeta[]) {
      const b = document.createElement('button');
      b.className = 'sample';
      b.type = 'button';
      b.dataset.sample = s.id;
      b.innerHTML = `<img src="./${s.file}" alt="" width="320" height="240" loading="lazy" /><span class="sample-title"></span>`;
      b.querySelector('.sample-title')!.textContent = s.title;
      b.setAttribute('aria-label', `Sample: ${s.title}`);
      b.addEventListener('click', () => void this.openSample(s.id));
      list.append(b);
    }
  }

  private busy(on: boolean, text = 'Reading your drawing…'): void {
    $('busy', HTMLElement).hidden = !on;
    $('busy-text', HTMLElement).textContent = text;
  }

  private error(message: string): void {
    this.busy(false);
    const el = $('start-error', HTMLElement);
    el.textContent = message;
    el.hidden = false;
    this.show('start');
  }

  async openSample(id: string): Promise<void> {
    const meta = (samples as SampleMeta[]).find((s) => s.id === id);
    if (!meta) return;
    this.busy(true);
    try {
      // Fetched rather than loaded as an <img>, so a sandboxed frame can still read its pixels.
      const res = await fetch(`./${meta.file}`);
      if (!res.ok) throw new Error(`the photo did not load (${res.status})`);
      const img = await createImageBitmap(await res.blob());
      const { pixels, canvas } = rasterise(img, 1600);
      img.close();
      const r = await recogniseAsync(pixels);
      const scale = r.width / meta.width;
      this.open(r, canvas, meta.blurb);
      this.session!.applySample(meta.symbols, (p) => ({ x: p.x * scale, y: p.y * scale }));
      this.afterChange();
      this.openId = id;
      history.replaceState(null, '', `#sample=${id}`);
    } catch (e) {
      this.error(`Could not open the sample: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async openFile(file: File): Promise<void> {
    this.busy(true);
    try {
      // Phone photos carry their rotation in EXIF; apply it as the camera intended.
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      const { pixels, canvas } = rasterise(bitmap, 1600);
      bitmap.close();
      const r = await recogniseAsync(pixels);
      this.open(r, canvas, '');
    } catch (e) {
      this.error(`Could not read that image: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private async recognisePad(): Promise<void> {
    this.busy(true);
    try {
      const r = await recogniseAsync(this.pad.toImage());
      this.open(r, this.pad.toCanvas(), '');
    } catch (e) {
      this.error(`Could not read the drawing: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private open(r: Recognition, photo: HTMLCanvasElement, blurb: string): void {
    this.openId = '';
    this.busy(false);
    $('start-error', HTMLElement).hidden = true;
    this.session = new Session(r);
    this.blurb = blurb;
    this.view.setScene(this.session, photo);
    this.view.selected = null;
    this.setMode('inspect');
    this.show('work');
    this.setPlaying(true);
    this.afterChange();
  }

  private setPlaying(on: boolean): void {
    this.playing = on;
    const b = $('play', HTMLElement);
    b.textContent = on ? 'Pause' : 'Play';
    b.setAttribute('aria-pressed', String(!on));
  }

  private setMode(mode: Mode): void {
    this.mode = mode;
    this.view.pendingNode = null;
    for (const b of document.querySelectorAll('[data-mode]'))
      b.setAttribute('aria-pressed', String((b as HTMLElement).dataset.mode === mode));
    $('mode-hint', HTMLElement).textContent =
      mode === 'wire' ? 'Tap one end, then the other, to draw a missing wire.' : '';
  }

  private tap(e: PointerEvent): void {
    const s = this.session;
    if (!s) return;
    const p = this.view.toImage(e.clientX, e.clientY);
    const reach = this.view.tapReach();
    if (this.mode === 'wire') {
      const n = this.view.nearestNode(p, reach * 1.5);
      if (n === null) return;
      if (this.view.pendingNode === null) this.view.pendingNode = n;
      else {
        s.addWire(this.view.pendingNode, n);
        this.view.pendingNode = null;
        this.afterChange();
      }
      return;
    }
    const hit = this.view.hitTest(p, reach);
    // A tap on a switch flips it, like the real thing.
    if (hit?.kind === 'part' && s.settings(hit.id).kind === 'switch') {
      s.toggleSwitch(hit.id);
      this.view.selected = hit;
      this.afterChange();
      return;
    }
    this.select(hit);
  }

  private select(hit: Hit): void {
    this.view.selected = hit;
    this.renderInspector();
  }

  private afterChange(): void {
    this.view.refreshTracks();
    this.renderSummary();
    this.renderWarnings();
    this.renderInspector();
    this.renderParts();
  }

  private frame(t: number): void {
    const dt = this.last ? Math.min(0.1, (t - this.last) / 1000) : 0;
    this.last = t;
    const s = this.session;
    if (s && !$('work', HTMLElement).hidden) {
      if (this.playing && s.advance(dt * this.speed)) {
        this.view.refreshTracks();
        this.sinceDom += dt;
        if (this.sinceDom > 0.2) {
          this.sinceDom = 0;
          this.renderWarnings();
          this.renderInspector();
          this.renderParts();
          $('clock', HTMLElement).textContent = `t = ${s.time.toFixed(1)} s`;
        }
      }
      this.view.draw(dt * this.speed, this.playing);
    }
    requestAnimationFrame((n) => {
      this.frame(n);
    });
  }

  private renderSummary(): void {
    const s = this.session!;
    const r = s.recognition;
    const counts = new Map<PartKind, number>();
    for (const p of s.circuit.parts) counts.set(p.kind, (counts.get(p.kind) ?? 0) + 1);
    const names = [...counts].map(([k, n]) => countName(k, n));
    const unsure = r.parts.filter((p) => p.confidence < 0.6).length;
    $('summary', HTMLElement).innerHTML = '';
    const h = document.createElement('p');
    h.className = 'summary-line';
    h.textContent = r.parts.length
      ? `Found ${listJoin(names)}, joined by ${s.circuit.wires.length} wires (${(r.milliseconds / 1000).toFixed(1)} s).`
      : 'No circuit symbols found in this picture.';
    $('summary', HTMLElement).append(h);
    const tip = document.createElement('p');
    tip.className = 'summary-tip';
    tip.textContent =
      this.blurb ||
      (unsure
        ? `${unsure} part${unsure > 1 ? 's are' : ' is'} circled: check ${unsure > 1 ? 'them' : 'it'}.`
        : 'Tap any part to read it or fix it. Tap a switch to flip it.');
    $('summary', HTMLElement).append(tip);
    $('clock', HTMLElement).hidden = !s.dynamic;
  }

  private renderWarnings(): void {
    const s = this.session!;
    const box = $('warnings', HTMLElement);
    const key = s.warnings.map((w) => w.title + w.detail).join('|');
    if (box.dataset.key === key) return;
    box.dataset.key = key;
    box.innerHTML = '';
    for (const w of s.warnings) box.append(warningCard(w));
  }

  private renderParts(): void {
    const s = this.session!;
    const list = $('parts', HTMLElement);
    list.innerHTML = '';
    for (const p of s.recognition.parts) {
      const settings = s.settings(p.id);
      if (settings.removed) continue;
      const r = s.solution.parts.get(p.id);
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'part-row';
      if (this.view.selected?.kind === 'part' && this.view.selected.id === p.id) b.setAttribute('aria-current', 'true');
      b.innerHTML = '<span class="part-name"></span><span class="part-reading"></span>';
      b.querySelector('.part-name')!.textContent = `${KIND_NAMES[settings.kind]}${p.confidence < 0.6 ? ' ?' : ''}`;
      b.querySelector('.part-reading')!.textContent = r
        ? `${formatVolts(Math.abs(r.voltage))} · ${formatAmps(r.current)}`
        : '';
      b.addEventListener('click', () => {
        this.select({ kind: 'part', id: p.id });
      });
      li.append(b);
      list.append(li);
    }
  }

  private renderInspector(): void {
    const box = $('inspector', HTMLElement);
    const s = this.session;
    const hit = this.view.selected;
    if (!s || !hit) {
      box.hidden = true;
      box.dataset.key = '';
      return;
    }
    box.hidden = false;
    if (hit.kind === 'part') this.partInspector(box, hit.id);
    else if (hit.kind === 'wire') {
      const i = s.solution.wireCurrent.get(hit.id) ?? 0;
      const key = `wire:${hit.id}:${amps(i)}`;
      if (box.dataset.key === key) return;
      box.dataset.key = key;
      box.innerHTML = '';
      box.append(heading('Wire'), readings([['Current', amps(Math.abs(i))]]));
      box.append(
        button('Delete this wire', () => {
          s.removeWire(hit.id);
          this.select(null);
          this.afterChange();
        }),
      );
    } else if (hit.kind === 'crossing') {
      const joined = s.edits.joinedCrossings.has(hit.node);
      const key = `cross:${hit.node}:${joined}`;
      if (box.dataset.key === key) return;
      box.dataset.key = key;
      box.innerHTML = '';
      box.append(heading('Wires crossing'));
      const p = document.createElement('p');
      p.className = 'note';
      p.textContent = joined
        ? 'Joined here, as if there were a dot.'
        : 'Two wires cross here without a dot, so they are not joined. Draw a dot where wires should connect.';
      box.append(p);
      box.append(
        button(joined ? 'Keep them apart' : 'Join them here', () => {
          s.toggleCrossing(hit.node);
          this.afterChange();
        }),
      );
    }
  }

  private partInspector(box: HTMLElement, id: string): void {
    const s = this.session!;
    const part = s.part(id);
    const st = s.settings(id);
    const r = s.solution.parts.get(id);
    const key = `part:${id}:${JSON.stringify(st)}:${r ? `${r.voltage.toPrecision(3)}:${r.current.toPrecision(3)}` : ''}`;
    if (box.dataset.key === key) return;
    const focused = document.activeElement?.id;
    box.dataset.key = key;
    box.innerHTML = '';
    box.append(heading(KIND_NAMES[st.kind]));
    if (part.confidence < 0.6) {
      const n = document.createElement('p');
      n.className = 'note warn';
      n.textContent = 'This symbol was hard to read. Check that it is the right kind of part.';
      box.append(n);
    }
    // What kind of part it is.
    const kinds = document.createElement('div');
    kinds.className = 'chips';
    kinds.setAttribute('role', 'group');
    kinds.setAttribute('aria-label', 'Kind of part');
    for (const k of Object.keys(KIND_NAMES) as PartKind[]) {
      const c = chip(KIND_NAMES[k], st.kind === k, () => {
        s.changeKind(id, k);
        this.afterChange();
      });
      kinds.append(c);
    }
    box.append(label('Kind'), kinds);

    const set = (patch: Parameters<Session['update']>[1]): void => {
      s.update(id, patch);
      this.afterChange();
    };
    switch (st.kind) {
      case 'cell':
        box.append(
          label('Voltage'),
          presetChips(BATTERY_PRESETS, st.emf ?? 1.5, volts, (v) => {
            set({ emf: v, internalResistance: 0.1 * v });
          }),
        );
        box.append(
          valueInput('emf-input', 'Voltage (V)', st.emf ?? 1.5, (v) => {
            set({ emf: v, internalResistance: 0.1 * v });
          }),
        );
        break;
      case 'resistor':
        box.append(
          label('Resistance'),
          presetChips(RESISTOR_PRESETS, st.resistance ?? 220, ohms, (v) => {
            set({ resistance: v });
          }),
        );
        box.append(
          valueInput('r-input', 'Resistance (Ω), for example 4k7', st.resistance ?? 220, (v) => {
            set({ resistance: v });
          }),
        );
        break;
      case 'capacitor':
        box.append(
          label('Capacitance'),
          presetChips(CAPACITOR_PRESETS, st.capacitance ?? 470e-6, farads, (v) => {
            set({ capacitance: v });
          }),
        );
        break;
      case 'led': {
        const c = document.createElement('div');
        c.className = 'chips';
        for (const colour of LED_COLOURS)
          c.append(
            chip(colour, st.colour === colour, () => {
              set({ colour });
            }),
          );
        box.append(label('Colour'), c);
        break;
      }
      case 'lamp': {
        const c = document.createElement('div');
        c.className = 'chips';
        for (const l of LAMP_PRESETS)
          c.append(
            chip(l.label, st.ratedVoltage === l.ratedVoltage && st.ratedCurrent === l.ratedCurrent, () => {
              set({ ratedVoltage: l.ratedVoltage, ratedCurrent: l.ratedCurrent });
            }),
          );
        box.append(label('Bulb'), c);
        break;
      }
      case 'switch':
        box.append(
          button(
            st.closed ? 'Open the switch' : 'Close the switch',
            () => {
              set({ closed: !st.closed });
            },
            'primary',
          ),
        );
        break;
      case 'diode':
        break;
    }
    if (r) {
      box.append(
        readings([
          ['Voltage across', volts(Math.abs(r.voltage))],
          ['Current', amps(Math.abs(r.current))],
          [st.kind === 'cell' ? 'Power delivered' : 'Power', watts(Math.abs(r.power))],
        ]),
      );
    }
    const row = document.createElement('div');
    row.className = 'row';
    if (st.kind === 'cell' || st.kind === 'led' || st.kind === 'diode')
      row.append(
        button('Turn round', () => {
          set({ flipped: !st.flipped });
        }),
      );
    row.append(
      button('Not a part', () => {
        set({ removed: true });
        this.select(null);
      }),
    );
    box.append(row);
    if (focused) document.getElementById(focused)?.focus();
  }
}

const PLURALS: Record<PartKind, [string, string]> = {
  cell: ['battery', 'batteries'],
  resistor: ['resistor', 'resistors'],
  lamp: ['lamp', 'lamps'],
  led: ['LED', 'LEDs'],
  diode: ['diode', 'diodes'],
  switch: ['switch', 'switches'],
  capacitor: ['capacitor', 'capacitors'],
};

function listJoin(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]!}`;
}

function countName(kind: PartKind, n: number): string {
  const [one, many] = PLURALS[kind];
  return `${n === 1 ? 'a' : n} ${n === 1 ? one : many}`.replace(/^a ([aeiou]|LED)/i, 'an $1');
}

function heading(text: string): HTMLElement {
  const h = document.createElement('h3');
  h.textContent = text;
  return h;
}

function label(text: string): HTMLElement {
  const l = document.createElement('p');
  l.className = 'field-label';
  l.textContent = text;
  return l;
}

function button(text: string, onClick: () => void, style = ''): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `btn ${style}`;
  b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}

function chip(text: string, on: boolean, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'chip';
  b.textContent = text;
  b.setAttribute('aria-pressed', String(on));
  b.addEventListener('click', onClick);
  return b;
}

function presetChips(
  values: number[],
  current: number,
  fmt: (v: number) => string,
  onPick: (v: number) => void,
): HTMLElement {
  const c = document.createElement('div');
  c.className = 'chips';
  for (const v of values)
    c.append(
      chip(fmt(v), Math.abs(v - current) < 1e-9 * Math.max(1, v), () => {
        onPick(v);
      }),
    );
  return c;
}

function valueInput(id: string, text: string, value: number, onSet: (v: number) => void): HTMLElement {
  const wrap = document.createElement('label');
  wrap.className = 'value-input';
  const span = document.createElement('span');
  span.textContent = text;
  const input = document.createElement('input');
  input.id = id;
  input.inputMode = 'decimal';
  input.autocomplete = 'off';
  input.value = String(Number(value.toPrecision(4)));
  const commit = (): void => {
    const v = parseValue(input.value);
    if (Number.isFinite(v) && v > 0) {
      input.removeAttribute('aria-invalid');
      onSet(v);
    } else input.setAttribute('aria-invalid', 'true');
  };
  input.addEventListener('change', commit);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') commit();
  });
  wrap.append(span, input);
  return wrap;
}

function readings(rows: [string, string][]): HTMLElement {
  const dl = document.createElement('dl');
  dl.className = 'readings';
  for (const [k, v] of rows) {
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = v;
    dl.append(dt, dd);
  }
  return dl;
}

function warningCard(w: Warning): HTMLElement {
  const d = document.createElement('div');
  d.className = `warning ${w.severity}`;
  d.setAttribute('role', w.severity === 'danger' ? 'alert' : 'status');
  const t = document.createElement('strong');
  t.textContent = w.title;
  const p = document.createElement('p');
  p.textContent = w.detail;
  d.append(t, p);
  return d;
}

/** Draws an image into a canvas no larger than `maxSide` and reads its pixels. */
function rasterise(src: ImageBitmap, maxSide: number): { pixels: RGBAImage; canvas: HTMLCanvasElement } {
  const w0 = src.width;
  const h0 = src.height;
  const k = Math.min(1, maxSide / Math.max(w0, h0));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w0 * k));
  canvas.height = Math.max(1, Math.round(h0 * k));
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
  return {
    pixels: {
      width: canvas.width,
      height: canvas.height,
      data: ctx.getImageData(0, 0, canvas.width, canvas.height).data,
    },
    canvas,
  };
}
