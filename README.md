# Nonogram solver

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/baburousaburo-a11y/nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/baburousaburo-a11y/nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

Built for the [make.fun bounty "Build the best nonogram solver"](https://make.fun/bounty/nonogram-solver-01-run-20261202).

A solver for make.fun's `nonogram-solver-01-run-20261202`: one run of
`node main.ts` answers all 10 puzzles of a set, writing
`<id>/solution.txt` (one line a row of `#` / `.`) under the output directory.

## How it solves

- `lines.ts` — an exact line solver. Two dynamic programs (forward: the
  first blocks fitting a prefix; backward: the remaining blocks fitting a
  suffix) weigh every placement of a line's clue that fits its known cells
  and settle the cells every placement agrees on.
- `solver.ts` — propagation of the line solver to a fixed point over dirty
  rows and columns only, then probing (each unknown cell tried filled and
  empty; a value that contradicts is ruled out, cells both trials agree on
  are kept), then depth-first search branching on the first unknown cell of
  the row or column with the fewest unknowns left.
- `main.ts` — reads `puzzle.txt` per instance, solves it, writes the grid.

## Determinism and budget

No clock, no randomness, no network: work is budgeted in line solves, sized
from each puzzle, so two runs of the same set write byte-identical answers.
A puzzle the budget cannot finish is still answered in format, its
undecided cells written as empty.
