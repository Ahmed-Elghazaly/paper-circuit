# How Graphite solves a circuit

The solver (`src/circuit/`) works the way SPICE does: modified nodal analysis, Newton's method for the parts that are not linear, and the trapezoidal rule for capacitors. It is written from scratch in TypeScript and has no dependencies.

## The circuit

A circuit is a set of numbered **points**, **ideal wires** between points, and **parts** with two terminals `a` and `b` (`a` is a cell's + and a diode's anode). Ideal wires and closed switches join points into **nets** (union–find). Each connected group of nets gets its own reference at 0 V, so two separate drawings on one page each solve on their own.

## Device models (`models.ts`)

| Part      | Model                                                                                       | Values                                                      |
| --------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Cell      | EMF E in series with internal resistance r: a branch current i with `V(a) − V(b) − r·i = E` | 1.5 V and 0.15 Ω per cell (a fresh AA alkaline)             |
| Resistor  | Ohm's law                                                                                   | 220 Ω or 10 Ω by default, 0.25 W rating                     |
| Lamp      | Tungsten filament: `R(V) = Rc + (Rh − Rc)·(                                                 | V                                                           | /Vr)^0.45`, with `Rh = Vr/Ir`and`Rc = Rh/10` | 2.5 V 0.3 A torch bulb. Light ∝ V^3.4 |
| Diode     | Shockley `I = Is·(exp(V/nVt) − 1)` behind series resistance Rs, at an internal node         | 1N4148: Is = 2.52 nA, n = 1.752, Rs = 0.568 Ω               |
| LED       | The same, with Is set so that the forward voltage at 20 mA is the datasheet typical         | Red 2.0 V, yellow 2.05 V, green 2.2 V, blue and white 3.2 V |
| Switch    | Open: nothing. Closed: an ideal wire                                                        |                                                             |
| Capacitor | Companion model in time; open in a DC operating point                                       | 470 µF by default                                           |

The thermal voltage `Vt = kT/q` uses the exact 2019 SI values of k and q at 25 °C. Like SPICE, a conductance GMIN = 10⁻¹² S sits across every junction and from every net to its reference, so floating pieces still have a defined voltage.

The lamp's exponent 0.45 is the usual fit for small tungsten lamps near their rating (current goes as V^0.55); the cold resistance of a tenth of the hot one is typical of a filament at room temperature. The model gives exactly the rated current at the rated voltage and has a positive slope everywhere, which keeps Newton's method well behaved.

## Newton's method (`solver.ts`)

Each iteration linearises the junctions and lamps at the present guess and solves the linear system.

- **Junction limiting.** A step in a junction's voltage is limited with SPICE's `pnjlim` (logarithmic above the critical voltage), and the exponential continues as a straight line beyond an exponent of 80, so a guess far off never overflows.
- **Convergence.** Every unknown must change by less than 10⁻⁹ of its size plus 10⁻¹² V (10⁻¹⁵ A for branch currents), and no junction step may have been limited. Parts held to the rest of the circuit only by leakage (10⁻¹² S) can stall above that at floating-point round-off; after 12 iterations, a change under 0.1 mV that has stopped shrinking is accepted too, because no further digits exist.
- **Source stepping.** If plain Newton does not converge in 200 iterations, every EMF is ramped from zero in 40 steps, each solve starting from the last.

## Linear algebra (`linalg.ts`)

Dense LU decomposition with partial pivoting: the matrices are a few dozen rows. The residual of each solution is computed in **double-double** arithmetic (Dekker's TwoProduct and TwoSum) and used for iterative refinement, so the answer is accurate to the last digit even when the matrix mixes 10¹² S and 10⁻¹² S.

## Time (`Simulator.step`)

Capacitors use the trapezoidal rule. After the circuit changes (a switch flips, a part is edited), the first step uses backward Euler, because the trapezoidal rule rings when a capacitor's current jumps. A step that fails to converge is retried as ten smaller backward-Euler steps. When a switch flips, every capacitor that still exists keeps its charge.

When a drawing is opened, capacitors start at their DC steady-state voltage, as if the circuit had been switched on for a while.

## Current in the wires (`topology.ts`)

The nodal equations say how much current enters and leaves each net, but not how it divides among ideal wires inside the net (any division satisfies Kirchhoff's laws). Real wire divides it to minimise the power lost: each wire is given a conductance of 1 / (its drawn length), and the currents in each net are solved for minimum energy (Thomson's principle). Parallel wires then share the current as copper wires of those lengths would, and the animation shows the current going where it really goes.

## Warnings (`diagnose.ts`)

| Warning                             | When                                                                                                                                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Short circuit                       | Both ends of a cell are in the same net. The wires along the short are found and highlighted.                                                                                  |
| Almost a short circuit              | A cell delivers more than 2 A (more for big batteries).                                                                                                                        |
| A battery is being pushed backwards | More than 1 mA flows into a cell's + terminal.                                                                                                                                 |
| The LED will burn out               | More than 30 mA. The suggested series resistor is the one that brings the LED to 20 mA, from the Thévenin equivalent of the rest of the circuit, rounded up to the E12 series. |
| An LED is reversed past its limit   | More than 5 V backwards.                                                                                                                                                       |
| An LED is the wrong way round       | Reverse biased, so dark.                                                                                                                                                       |
| An LED is too dim to see            | Under 0.2 mA while it has voltage across it.                                                                                                                                   |
| The lamp will blow                  | More than 1.3 × its rated voltage.                                                                                                                                             |
| A resistor will overheat            | More power than its rating.                                                                                                                                                    |
| No current flows                    | No part carries more than 0.1 µA, with the reason: an open switch, a diode the wrong way round, or a loop that never closes.                                                   |
| No battery                          | Parts but no cell.                                                                                                                                                             |

## How it is checked

`tests/solver.test.ts` checks the solver against hand calculations and exact formulas: Ohm's law with internal resistance, series and parallel networks, an unbalanced Wheatstone bridge, Millman's theorem, energy conservation, Kirchhoff's current law in wires, current sharing by length, the exact Lambert W solution for a diode or LED with a resistor (to 1 part in 10⁸), the LED forward voltages, the lamp model and its derivative, RC charging against `1 − e^(−t/RC)` with the error shrinking as the step shrinks, and awkward cases (floating parts, separate drawings, many LEDs straight on a battery).

`tests/spice.test.ts` builds 300 random circuits from every kind of part, writes each as a SPICE netlist with the same device models, and solves it with **ngspice 45.2** (WebAssembly, from the `eecircuit-engine` package):

- ngspice is run at a temperature that makes its kT/q, which uses the 2014 CODATA constants, equal Graphite's, and with `reltol = 1e-7` so that it converges as tightly as Graphite does.
- Each part has a 0 V source in series to measure its current, and each net an explicit 10¹² Ω to ground in place of GMIN.
- Result over 2407 parts: worst relative voltage difference **1.16 × 10⁻⁸**, worst relative current difference **9.68 × 10⁻⁸**.
- Not compared: 134 part voltages between islands joined only by leakage (where the answer is set by 10⁻¹² S conductances and both simulators are right to within their tolerances), currents through switches in loops of ideal wires (undetermined in ngspice, where a closed switch is a resistor), and 2 circuits where ngspice reported a converged answer that broke its own equations.
- A transient test charges a capacitor through a resistor and an LED and agrees with ngspice to **2.7 × 10⁻⁸ V**.

Both programs use the same models, so this checks that the equations are solved correctly, not that the models match real parts. The models come from the SPICE model of the 1N4148 and typical datasheet values; real parts vary.
