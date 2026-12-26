# Graphite

**Draw a circuit on paper, take a photo, and watch it run.** Graphite reads hand-drawn circuit symbols from a photo, works out how they are wired, solves the circuit the way a circuit simulator does, and animates the current through your own drawing: wires coloured by voltage, dots flowing at a speed set by the current, lamps and LEDs glowing as bright as they really would. It warns, in plain words, when something would go wrong: a short circuit, an LED with no resistor, a lamp on too many volts.

![The LED sample: a hand-drawn battery, resistor and LED, with the wires coloured by voltage, the LED glowing and its readings in the side panel](docs/images/led.jpg)

Everything runs in the browser. The photo never leaves the device: the page loads nothing from anywhere else and makes no network requests (see [Privacy](#privacy)).

|                                                                                                       |                                                                                                               |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| ![A short circuit: the wire that shorts the cell is highlighted and explained](docs/images/short.jpg) | ![The timer: with the switch open, the capacitor keeps the LED lit and the clock runs](docs/images/timer.jpg) |
| ![The start screen with six sample photos, upload, camera and a drawing pad](docs/images/start.jpg)   | ![The parallel lamps sample on a phone](docs/images/phone.jpg)                                                |

**Try it:** [live site](https://ahmed-elghazaly.github.io/paper-circuit/) · run it locally (below) · or deploy your own copy to GitHub Pages with the included workflow.

---

## Contents

- [What you can draw](#what-you-can-draw)
- [How to use it](#how-to-use-it)
- [Quick start](#quick-start)
- [How it works, in one minute](#how-it-works-in-one-minute)
- [Accuracy: what was measured, and how](#accuracy-what-was-measured-and-how)
- [Privacy](#privacy)
- [Engineering highlights](#engineering-highlights)
- [Tech stack and why](#tech-stack-and-why)
- [Project layout](#project-layout)
- [Scripts](#scripts)
- [Testing](#testing)
- [Browser support](#browser-support)
- [Accessibility](#accessibility)
- [Limitations and ideas](#limitations-and-ideas)
- [Licence](#licence)

Deep dives: [Recognition](docs/RECOGNITION.md) · [Solver](docs/SOLVER.md) · [Architecture](docs/ARCHITECTURE.md) · [Benchmark](docs/benchmark.md)

---

## What you can draw

The usual school and hobby symbols, drawn with any pen or pencil:

| Part      | Draw it as                                           | Notes                                                                    |
| --------- | ---------------------------------------------------- | ------------------------------------------------------------------------ |
| Cell      | A long line and a short line across the wire         | The long line is +. Two or more pairs make a battery (1.5 V per cell).   |
| Resistor  | A zigzag, or a rectangle (IEC style)                 | Starts at 220 Ω in a circuit with an LED, 10 Ω otherwise. Tap to change. |
| Lamp      | A circle, with or without a cross inside             | A 2.5 V 0.3 A torch bulb, or pick another.                               |
| LED       | A triangle pointing at a bar, with two little arrows | Red unless you pick another colour.                                      |
| Diode     | A triangle pointing at a bar                         | Modelled as a 1N4148.                                                    |
| Switch    | A lever lifted away from a contact                   | Starts open. Tap it to close it.                                         |
| Capacitor | Two equal lines across the wire                      | 470 µF; the clock starts when a circuit has one.                         |
| Junction  | A dot where wires meet                               | Where two lines cross without a dot, they are not joined.                |

Labels, scribbles and notes that touch no part of the circuit are ignored.

## How to use it

1. **Get a drawing in.** Take a photo or choose one (on a phone the button offers the camera), draw on the screen pad, or open one of the six samples. Flat paper, the whole circuit in frame, and no strong shadow across it work best.
2. **Check what was read.** Parts the recogniser was unsure of are circled with a dashed line. Tap a part to see its readings, change its kind or value, turn it round or remove it. Tap a crossing to join it, tap a wire to delete it, or switch to **Add wire** to draw a connection the photo missed.
3. **Play with it.** Tap a switch to flip it. Type values the way they are printed on parts (`4k7`, `220R`, `470u`). With a capacitor in the circuit, time runs: pick real time or slow motion.
4. **Read the warnings.** Each one says what happens and what to change: "The red LED carries 153 mA; it is made for 20.0 mA. Add a 120 Ω resistor in series with it."

The samples each tell a small story: the LED and its resistor, two lamps in parallel, a short circuit, an RC timer that keeps an LED lit after the switch opens, three lamps in series, and an LED put in the wrong way round.

## Quick start

```sh
npm install
npm run dev
```

Then open the printed localhost address. There are no runtime dependencies.

```sh
npm run build        # production build in dist/
npm run preview      # serve dist/ locally
npm run check        # types, lint, formatting, unit tests with coverage
npm run test:e2e     # build, then drive the app in Chromium
npm run benchmark    # recognition benchmark on 60 unseen synthetic photos
```

## How it works, in one minute

**Reading the photo** (classical computer vision with no machine-learned model, in a Web Worker; under a second in Node for a photo scaled to 1600 px):

1. Scale to 1400 px, take the darkest colour channel (blue ballpoint and red pen read as dark), and divide out the paper's own brightness, estimated with a grey-level closing, so shadows and uneven light drop away. Find the sheet of paper and ignore the table round it.
2. Threshold with hysteresis at levels set from the ink's own contrast, measure the pen width from the distance transform, and thin the strokes to one-pixel lines (Zhang–Suen).
3. Turn the thin lines into a graph of junctions and strokes, prune thinning artefacts, close tiny gaps, and find the faces of the plane graph: the closed shapes.
4. Classify: closed shapes become lamps (round), resistors (long boxes) or diodes and LEDs (triangles, with the bar and arrows found among the strokes that touch them). Runs of alternating corners become zigzag resistors. Short straight bars across a wire become cells, batteries and capacitors (by their lengths and thickness); a lever beside a contact becomes a switch. What is left is wire.
5. Connect the parts through the wires, keep crossings without a dot apart, bridge small gaps in the drawing, and drop marks that touch nothing.

**Solving the circuit** (modified nodal analysis, as in SPICE):

- Ideal wires and closed switches join points into nets. Cells are an EMF with internal resistance; resistors are linear; lamps are tungsten filaments whose resistance rises as they heat; diodes and LEDs follow the Shockley equation with series resistance.
- Newton's method with SPICE's junction voltage limiting, falling back to source stepping. Dense LU with iterative refinement in double-double arithmetic, so even near-singular circuits (a cell shorted by a wire, leakage-joined islands) solve to full precision.
- Capacitors integrate with the trapezoidal rule, with a backward-Euler step after every switch flip to avoid trapezoidal ringing.
- Current in ideal wires, which the nodal equations leave undetermined, is shared the way real wire shares it: in proportion to conductance, taken from each wire's drawn length.

## Accuracy: what was measured, and how

**The solver** is checked three ways in the unit tests:

- **Hand calculations:** series and parallel resistors, an unbalanced Wheatstone bridge, cells in parallel by Millman's theorem, cells in series and opposed, energy conservation, shorts through ideal wires, Kirchhoff's current law at every junction, lamps at their rating, and capacitor charging against the exact exponential.
- **Exact closed forms:** a diode or LED in series with a resistor has an exact solution in terms of the Lambert W function. The solver matches it to 1 part in 10⁸, for the 1N4148 on 9 V and for every LED colour on 4.5 V.
- **ngspice:** 300 random circuits with every kind of part are solved by ngspice 45.2 (compiled to WebAssembly) and by Graphite. Over 2407 parts, the worst relative difference was **1.2 × 10⁻⁸ in voltage and 9.7 × 10⁻⁸ in current**. A transient RC circuit with an LED agrees to 2.7 × 10⁻⁸ V. Both use identical device models, so this checks the numerics, not the models. Details and the handful of excluded cases are in [docs/SOLVER.md](docs/SOLVER.md).

The device models are physical constants, the standard 1N4148 SPICE model and typical datasheet figures for 5 mm LEDs, AA cells and torch bulbs. Real parts vary: an LED's forward voltage by about ±0.2 V, a cell's voltage with its age.

**The recogniser** was measured on synthetic photos, because no collection of real photographed hand-drawn circuits was available to test with. A generator (`src/synth/`) draws random circuits by a simulated hand (wobble, overshoot, uneven pressure, each person's own symbol habits), on paper, in ballpoint, felt-tip, marker or pencil, photographed at an angle under uneven light with shadow, blur, noise and JPEG compression. On 60 such photos from seeds the recogniser was never developed or tuned on:

| Measure                                                                                | Result          |
| -------------------------------------------------------------------------------------- | --------------- |
| Whole circuit exactly right (every part, its kind, its direction and every connection) | **41/60 (68%)** |
| Every connection right                                                                 | 50/60 (83%)     |
| Parts found with the right kind and direction                                          | 197/217 (91%)   |
| Marks wrongly read as extra parts                                                      | 0               |

By part: lamps 100%, cells 97%, switches 95%, capacitors 100%, LEDs 84%, resistors 79%, diodes 76%. The full per-photo table is in [docs/benchmark.md](docs/benchmark.md). These numbers say how well Graphite copes with the variation the generator models; real drawings will have habits it doesn't, so expect to fix a part now and then. That's why every part can be corrected in a tap.

## Privacy

- The photo is processed in the page, in a Web Worker. Nothing is uploaded.
- The production page sets a Content-Security-Policy of `default-src 'self'` with `connect-src 'self'`, `form-action 'none'` and `object-src 'none'`, so it cannot load or send anything to another site even by mistake.
- There are no runtime dependencies, fonts, analytics or trackers. A browser test fails if the page requests any address other than its own.
- Nothing is stored. The app works inside a sandboxed frame where storage is blocked, and a browser test checks that too.

## Engineering highlights

- **No machine learning, and no training data.** Every step of the recogniser is a documented geometric rule, so a wrong reading can be traced to the rule that made it.
- **A test generator instead of a dataset.** The same generator that measures the recogniser draws the six bundled sample photos; `npm run samples` regenerates them and fails unless each one, saved as JPEG and decoded again, is read exactly.
- **SPICE-grade numerics, written from scratch.** Junction limiting, source stepping, GMIN, convergence judged at the floating-point floor, double-double residuals.
- **Honest physics in the warnings.** The suggested LED resistor comes from the circuit's own Thévenin equivalent seen by the LED, rounded up to the E12 series.
- **One recogniser for every input.** The drawing pad renders its strokes to an image and goes through exactly the same pipeline as a photo.

## Tech stack and why

- **TypeScript (strict)** with **Vite**: a fast, dependency-free static build that works from any folder (relative paths) and inside sandboxed frames.
- **Canvas 2D** for the circuit view: a few hundred strokes and dots a frame, no need for WebGL.
- **A Web Worker** for recognition, falling back to the main thread where workers are blocked.
- **Vitest** for unit tests, **Playwright** for browser tests, **ESLint** (typescript-eslint strict, type-checked) and **Prettier**.
- **ngspice** (via `eecircuit-engine`) and **jpeg-js** are development dependencies only, for the cross-check and the sample photos. Neither is shipped.

## Project layout

```
src/
  circuit/   types, device models, linear algebra, topology, the solver, warnings
  vision/    raster operations, thinning, the stroke graph, the recogniser, netlist building, the worker
  synth/     the hand-drawn photo generator and the scorer used by tests and the benchmark
  app/       the app: session state, drawing pad, unit parsing, screens and inspector
  render/    the animated circuit view
  demo/      the sample photos' recipes and metadata
public/samples/   the six sample photos (generated)
tests/       unit tests (solver, ngspice cross-check, vision, recognition, warnings, session)
e2e/         Playwright browser tests
scripts/     benchmark, sample generation, screenshots, debugging helpers
docs/        deep dives and screenshots
```

## Scripts

| Script                                                | What it does                                                                               |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `npm run dev`                                         | Development server                                                                         |
| `npm run build`                                       | Type-check and build to `dist/`                                                            |
| `npm run build:artifact`                              | Build to `dist-artifact/` for hosting in a sandboxed frame (no CSP of its own, unminified) |
| `npm run check`                                       | Types, lint, formatting and unit tests with coverage thresholds                            |
| `npm run test:e2e`                                    | Build, serve and run the browser tests (set `CHROMIUM_PATH` to use your own Chromium)      |
| `npm run benchmark`                                   | Recognition benchmark; `-- <from> <count>` for other seeds                                 |
| `npm run samples`                                     | Regenerate the sample photos and check each is read exactly                                |
| `npx tsx scripts/debug-recognise.ts <seed or sample>` | Write an annotated picture of what the recogniser saw                                      |

## Testing

- **115 unit tests**: the solver against hand calculations and exact solutions, 300 circuits against ngspice, raster and graph operations, the recogniser on every sample photo, on crossings, on blank and speckled paper and on a batch of generated photos, the warnings, unit parsing and the editing session. Coverage thresholds are enforced in CI.
- **9 browser tests** against the production build: a clean load with no outside requests, each sample, editing a value until the LED burns out, the timer's clock, turning, changing and removing parts, uploading a file, drawing a circuit on the pad with the mouse and running it, a phone-sized screen, and running inside a sandboxed frame.
- GitHub Actions runs both on every push, and a second workflow deploys to GitHub Pages.

## Browser support

Current Chrome, Edge, Firefox and Safari, on desktop and phone. The browser tests run in Chromium; the others were not tested for this release. Recognition needs `createImageBitmap` and Canvas 2D, which all of them have.

## Accessibility

- Every control is a real button or input, reachable by keyboard, with visible focus.
- The parts list mirrors the canvas: each part, its reading and its warnings are available as text, and selecting a row selects the part.
- Warnings are in an `aria-live` region, and colour is never the only signal (warnings have titles, unsure parts are circled, crossings are marked).
- The animation can be paused, and the browser stops it while the page is hidden.

## Limitations and ideas

- Only the symbols above. Transistors, motors, buzzers, potentiometers, fuses and AC sources are not read.
- One circuit per photo. Photos may be taken at an angle, sideways or upside down (the benchmark includes all of these), but the paper should be flat.
- Values written next to parts are not read; they are typed in.
- Batteries are modelled as ideal cells with fixed internal resistance, with no discharge over time.
- Measured on synthetic photos only. Real photos would give a truer number; adding a set of them to the benchmark is the most useful next step.
- Ideas: read handwritten values, more symbols, export to a SPICE netlist, an AR mode on the live camera.

## Licence

MIT, see [LICENSE](LICENSE). Third-party facts and models are credited in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
