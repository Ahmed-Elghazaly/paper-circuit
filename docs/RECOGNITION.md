# How Graphite reads a drawing

The recogniser (`src/vision/`) turns a photo into a list of parts, the wires between them and the points where they meet. It uses no machine-learned model: every step is a geometric rule with a reason, and the numbers below are the ones in the code. Sizes are given in multiples of **w**, the measured pen width, so the same rules work for a fine pencil and a fat marker.

## 1. Ink (`preprocess.ts`, `raster.ts`)

1. **Scale** the photo so its longer side is 1400 px (area averaging, so thin lines survive).
2. **Darkness.** Take the darkest of the red, green and blue channels at each pixel. Blue ballpoint, red pen and graphite all read as dark in at least one channel, and paper is bright in all three.
3. **Even out the light.** Estimate the paper's own brightness with a grey-level closing (a maximum filter followed by a minimum filter, done in linear time with the van Herk / Gil–Werman method) wide enough to wipe out pen strokes. Ink darkness is `1 − pixel / background`, so a shadow across the page cancels out.
4. **Find the paper.** Flood-fill the background estimate, in 8 px blocks, from the brightest block in the middle third of the frame, through steps of less than 6% in brightness. A darker table round the paper is outside the fill, so its edge is not taken for a line. When the paper fills the frame the whole image is used.
5. **Threshold with hysteresis.** Seed pixels must be darker than `max(0.2, median + 9σ, 0.5 × contrast)` and grow into pixels darker than `max(0.1, median + 4.5σ, 0.38 × contrast)`, where the median and σ come from a robust estimate over the paper and the contrast is the ink's own. Faint pencil and bold marker both get thresholds that fit them.
6. **Clean up.** Remove specks, fill pinholes, and measure the pen width from the distance transform (Felzenszwalb–Huttenlocher, exact Euclidean) along the stroke centres.
7. **Thin** to one-pixel lines (Zhang–Suen), with a final pass that removes staircase corners.

## 2. The stroke graph (`graph.ts`, `recognize.ts`)

The thin lines become a graph: nodes where lines end or branch, edges along the lines between them, each edge keeping its points. Then `tidy` fixes what thinning gets wrong:

- **Spurs** shorter than 1.2 w at a junction are thinning artefacts and are removed.
- **Junctions** closer than 1.5 w are merged (an X thins into two Ys).
- **Tiny loops** with a perimeter under 10 w collapse into a single node marked as a **dot**: a filled junction dot, or a pinhole where strokes overlap. A loop too small to enclose a face at all (under 4 w) is a pinhole where two strokes cross and is simply removed.
- Nodes with exactly two edges are **dissolved**, joining the edges. A dot only matters where three or more lines meet.

`closeTinyGaps` joins a line end to a line it nearly touches (within 3 w, pointing at it), because people rarely close a corner exactly.

**Faces.** Each edge becomes two half-edges; walking round each node in angular order gives the faces of the plane graph, the closed shapes in the drawing. Faces that share an edge are grouped (a lamp's cross splits its circle into four faces), and each group is tried as one shape before its faces are tried alone.

## 3. Symbols

The recogniser looks for parts in order of how distinctive they are, and each part _consumes_ its edges so that later rules do not reuse them.

**Closed shapes**, from the faces:

| Shape        | Rule                                                                                                                                                                                                                                                                         |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Triangle     | The largest triangle in the convex hull covers more than 66% of the shape. It is a **diode**, or an **LED** if other short strokes (the arrows) touch it or sit close beside it. The apex is the corner a wire or a bar leaves from; the bar across the apex is the cathode. |
| Lamp         | Round: circularity `4πA/P²` above 0.84, or strokes inside the circle (the cross). Exactly two wires leave it, on opposite sides.                                                                                                                                             |
| Box resistor | Fills its minimum-area rectangle (over 80%), longer than wide (aspect over 1.35), with two wires leaving the short ends.                                                                                                                                                     |

Strokes that touch a shape but lead nowhere (a diode's bar, an LED's arrows) are found by walking each stroke that leaves the shape: if it runs out within 1.6 × the shape's size without reaching another part, it is a decoration.

**Zigzag resistors.** Along each chain of edges, sum the turning angle at corners. A zigzag has at least five alternating corners sharper than 0.9 rad, and the points of the line, measured from a straight line fitted through them, swing to alternate sides. A zigzag whose peaks touch each other thins into a "comb" of short spurs off a spine, which is recognised separately.

**Plates.** Short straight bars across a wire: a T-bar where a wire meets the bar's middle, or a free bar with no wire. A straight bar may stray from its chord by no more than `max(0.8 w, 10%)`. Pairs of facing parallel plates make:

- a **capacitor** when the two are nearly equal (the shorter at least 75% of the longer) and the same thickness;
- a **cell** otherwise, with the long plate as +; a run of alternating long and short plates is a **battery** of that many cells. Cells drawn next to each other in series are merged.

**Switches.** A lever: a straight stroke leaving a wire end at 0.2 to 1.25 rad from the wire's line, with its free end near the other wire's end, the contact.

## 4. Wiring (`recognize.ts`, `netlist.ts`)

- **Crossings.** A node where four lines meet, with no dot, and whose lines pair up into two straight lines, is a crossing: the two lines are not joined. The user can join it with a tap.
- **Gaps.** A part's terminal that touches nothing is bridged to the nearest line end or line within 7 w that points at it. Bridged wires are drawn dashed so the user can see the guess.
- **Ignored marks.** Pieces of the drawing that touch no part (labels, values, scribbles) are set aside.
- **Loose ends** are reported and marked with a ring.

`buildLayout` then gives every connection point a number, splits each crossing into two points, and builds the solver's circuit: each wire with its drawn length, each part with its values.

## 5. Confidence

Each part gets a confidence between 0 and 1 from how cleanly it met its rule (for example a triangle with a clear bar scores higher than one whose bar had to be found among nearby strokes). Parts under 0.6 are circled with a dashed line and the summary asks the user to check them.

## How it is measured

There is no public collection of photographed hand-drawn circuits that this project could use, so the recogniser is measured on synthetic photos (`src/synth/`):

- **Circuits:** a random loop or ladder with one to five parts, from all seven kinds.
- **Hand:** every stroke wobbles with a few slow sine waves and a tremor, overshoots or stops short at corners, and varies in pressure. Each "person" has habits: zigzag or box resistors, how many peaks, whether lamps have a cross, how big symbols are, a thicker plate on cells.
- **Ink and paper:** blue or black ballpoint, felt-tip, marker or pencil, at pen widths from 0.35 to 1.4 mm; paper tint and texture.
- **Camera:** a perspective view of the page (some sideways or upside down), uneven light, a soft shadow, blur, sensor noise and, in the benchmark, JPEG compression at quality 70 to 92.

`evaluate.ts` scores a recognition against the circuit that was drawn: each drawn part must be matched by a found part of the same kind, the same way round, and the found circuit's nets must match the drawn nets exactly. Seeds below 5000 were used while developing; seeds 5000–5059 are the held-out set in the README and [benchmark.md](benchmark.md).

The generator was written to be harder than tidy drawings, but it cannot model everything real people do, so the held-out score is a guide, not a promise. Real photos added to the benchmark would be the best way to improve it.
