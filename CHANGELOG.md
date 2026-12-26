# Changelog

## 1.0.0 (2026-12-20)

First release.

- Recognises cells and batteries, resistors (zigzag and box), lamps, LEDs, diodes, switches, capacitors, junction dots and crossings from a photo of a hand-drawn circuit, with classical computer vision in a Web Worker.
- Modified nodal analysis with Newton's method, SPICE junction limiting, source stepping and double-double iterative refinement; tungsten lamp, Shockley diode and LED, cell and capacitor models; trapezoidal time steps; wire currents shared by drawn length.
- Plain-language warnings, including a suggested E12 resistor for an LED that would burn out.
- Animated view on the user's own drawing: wires coloured by voltage, current shown as moving dots, lamps and LEDs glowing, labels with readings.
- Every part can be inspected and corrected: kind, value, direction, removal; wires can be added and deleted, crossings joined.
- Photo upload, a drawing pad and six sample photos, so it works without a camera.
- A synthetic hand-drawn photo generator and a held-out benchmark (41 of 60 circuits read exactly).
- Cross-checked against ngspice 45.2 on 300 random circuits (agreement to 1 part in 10⁷).
- 115 unit tests, 9 Playwright browser tests, GitHub Actions CI and a GitHub Pages deploy.
