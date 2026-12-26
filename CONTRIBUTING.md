# Contributing

1. `npm install`, then `npm run dev` and open the printed localhost address.
2. The solver (`src/circuit`) and the recogniser (`src/vision`) are pure TypeScript and run in Node; keep DOM and canvas code in `src/app` and `src/render`, and keep it thin.
3. A new device model needs a source for every number, in a comment and in [docs/SOLVER.md](docs/SOLVER.md), and a test against a hand calculation or an exact formula. If ngspice has an equivalent, add it to `tests/spice.test.ts`.
4. A recogniser change should not lower the benchmark. Develop against seeds below 5000 (`npx tsx scripts/debug-recognise.ts <seed>` shows what was read), then run `npm run benchmark` on the held-out seeds 5000–5059 once, at the end, and run `npm run format` to tidy the report it writes. If you change the recogniser or the generator, run `npm run samples` to check the sample photos are still read exactly.
5. Before pushing, run `npm run check` (types, lint, formatting, unit tests with coverage thresholds) and `npm run test:e2e` (builds and runs the browser tests; set `CHROMIUM_PATH` to use your own Chromium).
6. Write in plain words, in comments and in the interface. Say what was measured and how; don't promise more.
