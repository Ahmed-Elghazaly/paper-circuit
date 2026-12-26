# Architecture

Graphite is a static single-page app with no runtime dependencies. Everything happens in the browser: reading the photo, solving the circuit and drawing it.

```
photo / file / drawing pad / sample
        │  createImageBitmap → canvas → RGBA pixels (longest side 1600 px)
        ▼
vision/run.ts ── Web Worker (vision/worker.ts), or the main thread if workers are blocked
        │  recognise(): ink → thin lines → stroke graph → symbols → wiring
        ▼
Recognition  { parts, wires, nodes, crossings, dangling, ignored marks, working image }
        │
        ▼
app/session.ts ── the user's edits (values, kinds, flips, removed parts, wires, joined crossings)
        │  vision/netlist.ts buildLayout(): numbered points + solver circuit
        ▼
circuit/solver.ts ── Simulator: DC operating point, or time steps with capacitors
        │  circuit/diagnose.ts: plain-language warnings
        ▼
render/CircuitView.ts ── canvas: photo, voltage-coloured wires, flowing dots, glow, labels
app/App.ts ── screens, side panel, inspector, parts list, warnings
```

## Modules

| Folder        | Pure?                                | What it holds                                                                                                                           |
| ------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `src/circuit` | yes                                  | Circuit types, device models, dense LU with double-double refinement, nets and wire currents, the simulator, warnings                   |
| `src/vision`  | yes, except `run.ts` and `worker.ts` | Raster operations, thinning, the stroke graph and its faces, the recogniser, the netlist builder                                        |
| `src/synth`   | yes                                  | The hand-drawn photo generator and the scorer, used by tests, the benchmark and the sample photos. Only the ink list is used by the app |
| `src/app`     | `session.ts` and `units.ts` are      | The editing session, value parsing and formatting, the drawing pad, the DOM                                                             |
| `src/render`  | no                                   | The animated canvas view                                                                                                                |
| `src/demo`    | data                                 | Recipes and metadata for the six sample photos                                                                                          |

Everything marked pure runs in Node, which is how the unit tests, the benchmark and the ngspice cross-check exercise the real code.

## Data flow details

- **Recognition is the slow step** (about a second), so it runs in a worker. The working image comes back as a transferred buffer. If a worker cannot start (some sandboxed frames), `run.ts` runs the same function on the main thread.
- **Edits never touch the recognition.** They live in `Edits` and the circuit is rebuilt from both each time, so "Not a part" or a changed kind can always be undone by changing it back, and a part keeps its id.
- **Ids are stable** across rebuilds, so the simulator keeps capacitor charge when a switch flips or a value changes.
- **Time.** With a capacitor present, each animation frame advances simulated time by the frame time × the chosen speed, in steps of 0.5 ms (at most 400 a frame). Without one, the DC solution is computed once per edit.
- **Drawing.** Wire colour is the net's voltage on a fixed scale from 0 V to the highest voltage in the circuit. Dot speed grows with the logarithm of the current, so 1 µA and 1 A are both visible. Conventional current flows + to −; a toggle shows electrons going the other way.

## Hosting

- `npm run build` gives `dist/`, with relative paths, which works from any folder, GitHub Pages included (`.github/workflows/pages.yml`).
- The page's Content-Security-Policy allows only its own origin. `npm run build:artifact` gives `dist-artifact/` without that policy and unminified, for a host frame that applies its own.
- Nothing is stored and no request leaves the page's origin.

## Development tools

- `scripts/make-samples.ts` renders the six sample photos from their recipes in `src/demo/specs.ts`, writes `src/demo/samples.json` and checks each JPEG is read exactly.
- `scripts/benchmark.ts` measures recognition on generated photos and writes `docs/benchmark.md`.
- `scripts/debug-recognise.ts` writes an annotated picture of what the recogniser saw in one generated photo or sample.
- `scripts/synth-preview.ts` writes one generated photo, and `scripts/screenshots.mjs` the README's screenshots.
