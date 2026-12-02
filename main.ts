// Nonogram solver entry: one run answers every instance of a set.
//
// Reads each <id>/puzzle.txt under the input directory (MAKEFUN_INPUT_DIR,
// default /input) and writes <id>/solution.txt under the output directory
// (MAKEFUN_OUTPUT_DIR, default /output), one line a row of '#' and '.'.
//
// Each puzzle gets a deterministic work budget counted in line solves, sized
// from the puzzle itself, so the run's cost never depends on the clock and
// two runs write the same bytes. A puzzle the budget cannot finish is still
// answered in the stated format, its undecided cells written as empty.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parsePuzzle, renderGrid, solvePuzzle } from './solver.ts';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

/**
 * A puzzle's line-solve budget. Bigger grids need more propagation per
 * settled cell, so the budget grows with the grid and with its perimeter
 * (the number of lines a cascade can cross), plus a flat allowance for the
 * search at the end. It is capped by size: medium puzzles get room for a
 * productive probe (the practice set's hardest solved puzzle takes ~76,000
 * work, most of it probing), while large puzzles are capped lower because
 * their probes settle almost nothing and the search cannot finish them —
 * a cap keeps the whole set's wall time inside the budget.
 */
function workBudget(puzzle: { width: number; height: number }): number {
  const cells = puzzle.width * puzzle.height;
  const lines = puzzle.width + puzzle.height;
  const budget = 20000 + 60 * cells + 400 * lines;
  if (cells <= 1000) return Math.min(budget, 60000);
  if (cells <= 2500) return Math.min(budget, 150000);
  return Math.min(budget, 60000);
}

for (const id of readdirSync(INPUT_DIR).sort()) {
  solveOne(id);
}

/**
 * Solve one instance and write its answer. The grid is always written in
 * the stated format, even when the budget runs out before a solution: the
 * undecided cells are written as empty, so the instance stays answered.
 */
function solveOne(id: string): void {
  const puzzle = parsePuzzle(readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8'));
  const { grid } = solvePuzzle(puzzle, workBudget(puzzle));
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), renderGrid(puzzle, grid));
}
