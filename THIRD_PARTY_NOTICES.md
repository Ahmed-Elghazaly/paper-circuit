# Third-party notices

Graphite's own code is MIT-licensed (see [LICENSE](LICENSE)). It has no runtime dependencies: nothing from anyone else is shipped in the build.

## Models, constants and methods

- **1N4148 diode model** (IS = 2.52 nA, N = 1.752, RS = 0.568 Ω) in `src/circuit/models.ts`: the parameters of the widely published SPICE model for this part. Numbers only.
- **LED, cell and lamp values** are typical datasheet figures for 5 mm indicator LEDs, AA alkaline cells and 2.5 V torch bulbs, and the usual tungsten-lamp rules of thumb (current ∝ V^0.55, light ∝ V^3.4).
- **Physical constants:** the Boltzmann constant and elementary charge as fixed by the 2019 redefinition of the SI.
- **Algorithms** implemented from their published descriptions, with no code copied: modified nodal analysis and SPICE-style junction limiting (`pnjlim`, after Nagel's SPICE2 thesis, 1975), Dekker's double-length arithmetic (1971), Zhang–Suen thinning (1984), the exact distance transform of Felzenszwalb and Huttenlocher (2012), and the van Herk / Gil–Werman running maximum (1992–93).

The sample photos, symbol guide, icons and every other image are made by this project (the sample photos by its own generator).

## Development-only dependencies

These are used to test the project and are not shipped:

- **eecircuit-engine** (MIT), which packages **ngspice** (modified BSD licence), compiled to WebAssembly: used by `tests/spice.test.ts` to cross-check the solver.
- **jpeg-js** (BSD-3-Clause): JPEG encoding and decoding for the sample photos, the benchmark and the tests.
- **tsx** (MIT), Vite, TypeScript, Vitest, Playwright, ESLint, typescript-eslint, Prettier and their dependencies, which build, lint and test the project. Their licences are in their packages under `node_modules`.
