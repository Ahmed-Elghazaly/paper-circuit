/**
 * A drawing pad for sketching a circuit on screen with a finger, pen or mouse.
 * The strokes are rendered to an image and go through exactly the same
 * recogniser as a photo.
 */

import type { RGBAImage } from '../vision/raster';

interface PadStroke {
  points: { x: number; y: number }[];
  width: number;
}

export class DrawingPad {
  private strokes: PadStroke[] = [];
  private current: PadStroke | null = null;
  private readonly ctx: CanvasRenderingContext2D;
  /** Pen width as a fraction of the pad's width. */
  penWidth = 0.004;
  onChange: () => void = () => undefined;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    canvas.addEventListener('pointerdown', (e) => {
      this.down(e);
    });
    canvas.addEventListener('pointermove', (e) => {
      this.move(e);
    });
    canvas.addEventListener('pointerup', () => {
      this.up();
    });
    canvas.addEventListener('pointercancel', () => {
      this.up();
    });
    canvas.addEventListener('pointerleave', () => {
      this.up();
    });
  }

  get empty(): boolean {
    return this.strokes.length === 0;
  }

  private pos(e: PointerEvent): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.width };
  }

  private down(e: PointerEvent): void {
    e.preventDefault();
    this.canvas.setPointerCapture(e.pointerId);
    this.current = { points: [this.pos(e)], width: this.penWidth };
    this.strokes.push(this.current);
    this.draw();
  }

  private move(e: PointerEvent): void {
    if (!this.current) return;
    const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
    for (const ev of events.length ? events : [e]) this.current.points.push(this.pos(ev));
    this.draw();
  }

  private up(): void {
    if (!this.current) return;
    this.current = null;
    this.onChange();
  }

  undo(): void {
    this.strokes.pop();
    this.draw();
    this.onChange();
  }

  clear(): void {
    this.strokes = [];
    this.draw();
    this.onChange();
  }

  resize(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const r = this.canvas.getBoundingClientRect();
    this.canvas.width = Math.round(r.width * dpr);
    this.canvas.height = Math.round(r.height * dpr);
    this.draw();
  }

  private paint(ctx: CanvasRenderingContext2D, width: number, height: number, ink: string, paper: string): void {
    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = ink;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const s of this.strokes) {
      ctx.lineWidth = s.width * width;
      ctx.beginPath();
      s.points.forEach((p, i) => {
        if (i) ctx.lineTo(p.x * width, p.y * width);
        else ctx.moveTo(p.x * width, p.y * width);
      });
      if (s.points.length === 1) ctx.lineTo(s.points[0]!.x * width + 0.1, s.points[0]!.y * width);
      ctx.stroke();
    }
  }

  draw(): void {
    this.paint(this.ctx, this.canvas.width, this.canvas.height, '#1f2937', '#fffdf8');
  }

  /** The drawing as an image for the recogniser: dark ink on white, 1400 pixels wide. */
  toImage(): RGBAImage {
    const r = this.canvas.getBoundingClientRect();
    const width = 1400;
    const height = Math.round((width * r.height) / Math.max(1, r.width));
    const off = document.createElement('canvas');
    off.width = width;
    off.height = height;
    const ctx = off.getContext('2d')!;
    this.paint(ctx, width, height, '#111111', '#ffffff');
    return { width, height, data: ctx.getImageData(0, 0, width, height).data };
  }

  /** The drawing as something to show behind the overlay. */
  toCanvas(): HTMLCanvasElement {
    const img = this.toImage();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
    return c;
  }
}
