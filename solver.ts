// Whole-grid solving: propagation to a fixed point, probing, and depth-first
// search, all driven by a deterministic budget counted in line solves. No
// clock is read anywhere: the same puzzle always takes the same path, so two
// runs write the same bytes.
//
// The grid is a Uint8Array, row-major, one byte a cell: 0 unknown, 1 filled,
// 2 empty (see lines.ts). Propagation keeps a dirty set of rows and columns
// and re-solves only those, so a single guessed cell costs a small cascade
// instead of a whole fresh pass. Probing tries each unknown cell both ways
// on a copy; a value that contradicts is ruled out, and cells both trials
// agree on are kept. Search branches on a whole line: the row or column
// with the fewest consistent placements is enumerated and each placement
// tried in turn (filled-first cell branching is the fallback when every
// line still has too many placements).

import {
  EMPTY,
  FILLED,
  UNKNOWN,
  clueOfLine,
  countLinePlacements,
  enumerateLinePlacements,
  makeLineScratch,
  solveLine,
} from './lines.ts';
import type { LineScratch } from './lines.ts';

export interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
}

/** Parse puzzle.txt: "<width> <height>", then H row clues, then W column clues. */
export function parsePuzzle(text: string): Puzzle {
  const lines = text.split('\n');
  const [width, height] = lines[0]!.trim().split(/\s+/).map(Number);
  const readClue = (s: string | undefined): number[] => {
    const t = (s ?? '').trim();
    if (t === '' || t === '0') return [];
    return t.split(/\s+/).map(Number);
  };
  const rows: number[][] = [];
  const cols: number[][] = [];
  for (let y = 0; y < height; y++) rows.push(readClue(lines[1 + y]));
  for (let x = 0; x < width; x++) cols.push(readClue(lines[1 + height + x]));
  return { width, height, rows, cols };
}

/** Whether a fully decided grid satisfies every clue. */
export function verifyGrid(puzzle: Puzzle, grid: Uint8Array): boolean {
  const { width: W, height: H } = puzzle;
  const same = (a: number[], b: number[]): boolean =>
    a.length === b.length && a.every((v, i) => v === b[i]);
  const line = new Uint8Array(Math.max(W, H));
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) line[x] = grid[y * W + x]!;
    if (!same(clueOfLine(line.subarray(0, W)), puzzle.rows[y]!)) return false;
  }
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) line[y] = grid[y * W + x]!;
    if (!same(clueOfLine(line.subarray(0, H)), puzzle.cols[x]!)) return false;
  }
  return true;
}

export type Status = 'solved' | 'stuck' | 'contradiction' | 'budget';

/** Work counted in line solves; the budget caps it, never the clock. */
export interface Work {
  used: number;
  limit: number;
}

interface Engine {
  puzzle: Puzzle;
  work: Work;
  scratch: LineScratch;
  rowBuf: Uint8Array;
  rowOut: Uint8Array;
  colBuf: Uint8Array;
  colOut: Uint8Array;
  rowDirty: Uint8Array;
  colDirty: Uint8Array;
  exhausted: boolean;
  nodes: number;
  lineBranch: boolean;
  nodeProbeBelow: number;
}

function makeEngine(puzzle: Puzzle, work: Work, lineBranch: boolean, nodeProbeBelow: number): Engine {
  const n = Math.max(puzzle.width, puzzle.height);
  let maxBlocks = 0;
  for (const clue of [...puzzle.rows, ...puzzle.cols]) maxBlocks = Math.max(maxBlocks, clue.length);
  return {
    puzzle,
    work,
    scratch: makeLineScratch(n, maxBlocks),
    rowBuf: new Uint8Array(n),
    rowOut: new Uint8Array(n),
    colBuf: new Uint8Array(n),
    colOut: new Uint8Array(n),
    rowDirty: new Uint8Array(puzzle.height),
    colDirty: new Uint8Array(puzzle.width),
    exhausted: false,
    nodes: 0,
    lineBranch,
    nodeProbeBelow,
  };
}

function spend(engine: Engine): boolean {
  engine.work.used++;
  return engine.work.used <= engine.work.limit;
}

/**
 * Solve one line of `grid` through the engine's scratch buffers. The line's
 * cells before the solve stay in the matching buffer, so the caller can tell
 * which cells changed by comparing. Returns false on contradiction; sets
 * engine.exhausted when the budget ran out (then the grid is untouched).
 */
function solveGridLine(
  engine: Engine,
  grid: Uint8Array,
  isRow: boolean,
  index: number,
): boolean {
  const { puzzle, rowBuf, rowOut, colBuf, colOut } = engine;
  const { width: W, height: H } = puzzle;
  if (isRow) {
    let unknown = 0;
    for (let x = 0; x < W; x++) {
      const v = grid[index * W + x]!;
      rowBuf[x] = v;
      if (v === UNKNOWN) unknown++;
    }
    if (unknown === 0) return true;
    if (!spend(engine)) {
      engine.exhausted = true;
      return true;
    }
    if (!solveLine(rowBuf.subarray(0, W), puzzle.rows[index]!, rowOut.subarray(0, W), engine.scratch)) {
      return false;
    }
    for (let x = 0; x < W; x++) {
      if (rowOut[x] !== rowBuf[x]) grid[index * W + x] = rowOut[x]!;
    }
    return true;
  }
  let unknown = 0;
  for (let y = 0; y < H; y++) {
    const v = grid[y * W + index]!;
    colBuf[y] = v;
    if (v === UNKNOWN) unknown++;
  }
  if (unknown === 0) return true;
  if (!spend(engine)) {
    engine.exhausted = true;
    return true;
  }
  if (!solveLine(colBuf.subarray(0, H), puzzle.cols[index]!, colOut.subarray(0, H), engine.scratch)) {
    return false;
  }
  for (let y = 0; y < H; y++) {
    if (colOut[y] !== colBuf[y]) grid[y * W + index] = colOut[y]!;
  }
  return true;
}

/**
 * Line solving to a fixed point on `grid`, in place. Only the dirty rows and
 * columns are re-solved; a settled line marks the crossing lines dirty. When
 * `seedRow`/`seedCol` are given, only those lines start dirty (a trial that
 * changed one cell). Returns the grid's status.
 */
function propagate(
  engine: Engine,
  grid: Uint8Array,
  seedRow: number = -1,
  seedCol: number = -1,
): Status {
  const { width: W, height: H } = engine.puzzle;
  const { rowDirty, colDirty, rowBuf, colBuf } = engine;
  rowDirty.fill(0);
  colDirty.fill(0);
  if (seedRow < 0) {
    rowDirty.fill(1);
    colDirty.fill(1);
  } else {
    rowDirty[seedRow] = 1;
    colDirty[seedCol] = 1;
  }
  for (;;) {
    let changed = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      if (!solveGridLine(engine, grid, true, y)) return 'contradiction';
      if (engine.exhausted) return 'budget';
      const rowStart = y * W;
      for (let x = 0; x < W; x++) {
        if (grid[rowStart + x] !== rowBuf[x]) {
          colDirty[x] = 1;
          changed = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      if (!solveGridLine(engine, grid, false, x)) return 'contradiction';
      if (engine.exhausted) return 'budget';
      for (let y = 0; y < H; y++) {
        if (grid[y * W + x] !== colBuf[y]) {
          rowDirty[y] = 1;
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return verifyGrid(engine.puzzle, grid) ? 'solved' : 'contradiction';
}

/** Count the unknown cells of a grid. */
function countUnknown(grid: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) n++;
  return n;
}

/**
 * One probe pass over `grid`, in place: every unknown cell is tried filled
 * and empty on a copy (each trial propagated from that one cell). A value
 * that contradicts is ruled out; cells both trials settle the same way are
 * kept. Returns 'solved' when a trial finished the puzzle, 'contradiction'
 * when both values of some cell contradict, 'budget' when the work ran out,
 * or 'stuck' (with `changed` saying whether the pass moved anything).
 * `workCap` stops the pass early once the work used reaches it, and
 * `maxCells` stops it after that many unknown cells have been tried, so
 * probing cannot eat the whole budget on a grid it barely moves.
 */
function probePass(
  engine: Engine,
  grid: Uint8Array,
  workCap: number = Infinity,
): { status: Status; changed: boolean } {
  const { width: W } = engine.puzzle;
  let changed = false;
  let tried = 0;
  for (let cell = 0; cell < grid.length; cell++) {
    if (engine.work.used >= workCap) return { status: 'stuck', changed };
    if (grid[cell] !== UNKNOWN) continue;
    // A pass that has tried many cells without settling any is
    // unproductive: stop it early instead of paying for the rest.
    if (tried >= 800 && !changed) return { status: 'stuck', changed };
    tried++;
    const y = Math.floor(cell / W);
    const x = cell % W;
    let first: { grid: Uint8Array; status: Status } | null = null;
    let second: { grid: Uint8Array; status: Status } | null = null;
    for (const value of [FILLED, EMPTY]) {
      const trial = grid.slice();
      trial[cell] = value;
      const status = propagate(engine, trial, y, x);
      if (status === 'budget') return { status: 'budget', changed };
      if (value === FILLED) first = { grid: trial, status };
      else second = { grid: trial, status };
      if (status === 'solved') {
        grid.set(trial);
        return { status: 'solved', changed: true };
      }
    }
    const a = first!;
    const b = second!;
    if (a.status === 'contradiction' && b.status === 'contradiction') {
      return { status: 'contradiction', changed };
    }
    // Whether this cell's trials moved anything: only then is a fresh
    // propagation over the grid worthwhile (a stale outer flag would
    // re-propagate after every cell once anything had moved).
    let cellChanged = false;
    if (a.status === 'contradiction') {
      // The other trial's grid is already propagated: adopt it as-is.
      grid.set(b.grid);
      changed = true;
    } else if (b.status === 'contradiction') {
      grid.set(a.grid);
      changed = true;
    } else {
      // Both trials live: keep every cell they settle the same way.
      for (let i = 0; i < grid.length; i++) {
        if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
          grid[i] = a.grid[i]!;
          cellChanged = true;
        }
      }
    }
    if (cellChanged) {
      changed = true;
      const status = propagate(engine, grid);
      if (status === 'budget') return { status: 'budget', changed };
      if (status !== 'stuck') return { status, changed: true };
    }
  }
  return { status: 'stuck', changed };
}

/**
 * The line to branch on: the row or column with the fewest consistent
 * placements. Returns its placements when there are at most `cap` of them.
 * Otherwise returns the first unknown cell of the row or column with the
 * fewest unknowns left, for a plain cell branch: a line whose placement
 * count is only known to exceed the cap says nothing about where to guess.
 */
function pickBranch(
  engine: Engine,
  grid: Uint8Array,
  cap: number,
): { isRow: boolean; index: number; placements: Uint8Array[] | null; firstUnknown: number } {
  const { puzzle, rowBuf, colBuf } = engine;
  const { width: W, height: H } = puzzle;
  let bestIsRow = true;
  let bestIndex = 0;
  let bestCount = Infinity;
  let fewCount = Infinity;
  let fewFirstUnknown = -1;
  const consider = (isRow: boolean, index: number, line: Uint8Array, clue: number[]): void => {
    let unknowns = 0;
    let first = -1;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === UNKNOWN) {
        unknowns++;
        if (first < 0) first = i;
      }
    }
    if (unknowns === 0) return;
    if (unknowns < fewCount) {
      fewCount = unknowns;
      fewFirstUnknown = isRow ? index * W + first : first * W + index;
    }
    const count = countLinePlacements(line, clue, cap);
    if (count < bestCount) {
      bestCount = count;
      bestIsRow = isRow;
      bestIndex = index;
    }
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) rowBuf[x] = grid[y * W + x]!;
    consider(true, y, rowBuf.subarray(0, W), puzzle.rows[y]!);
  }
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) colBuf[y] = grid[y * W + x]!;
    consider(false, x, colBuf.subarray(0, H), puzzle.cols[x]!);
  }
  let placements: Uint8Array[] | null = null;
  if (bestCount <= cap) {
    if (bestIsRow) {
      for (let x = 0; x < W; x++) rowBuf[x] = grid[bestIndex * W + x]!;
      placements = enumerateLinePlacements(
        rowBuf.subarray(0, W),
        puzzle.rows[bestIndex]!,
        cap,
      );
    } else {
      for (let y = 0; y < H; y++) colBuf[y] = grid[y * W + bestIndex]!;
      placements = enumerateLinePlacements(
        colBuf.subarray(0, H),
        puzzle.cols[bestIndex]!,
        cap,
      );
    }
  }
  return { isRow: bestIsRow, index: bestIndex, placements, firstUnknown: fewFirstUnknown };
}

/** Write a placement (a decided line) into a grid copy. */
function applyPlacement(
  grid: Uint8Array,
  width: number,
  isRow: boolean,
  index: number,
  placement: Uint8Array,
): void {
  if (isRow) {
    for (let x = 0; x < placement.length; x++) grid[index * width + x] = placement[x]!;
  } else {
    for (let y = 0; y < placement.length; y++) grid[y * width + index] = placement[y]!;
  }
}

const BRANCH_CAP = 32;

/** The unknown cell to branch on: the first unknown cell of the row or column with the fewest unknowns. */
function branchCell(puzzle: Puzzle, grid: Uint8Array): number {
  const { width: W, height: H } = puzzle;
  let best = -1;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  return best;
}

/**
 * Depth-first search from `grid` (changed in place on success). At each node
 * the grid is propagated; a stuck node with few unknowns left gets one probe
 * pass first, then the search branches on the most constrained line's
 * placements (or its first unknown cell when the line has too many).
 * Returns true when a solution was found.
 */
function search(engine: Engine, grid: Uint8Array): boolean {
  engine.nodes++;
  const status = propagate(engine, grid);
  if (engine.exhausted || status === 'budget') return false;
  if (status === 'contradiction') return false;
  if (status === 'solved') return true;
  // A nearly finished grid is worth one probe pass before guessing: probing
  // settles more per line solve when little is unknown.
  if (countUnknown(grid) <= engine.nodeProbeBelow) {
    const probe = probePass(engine, grid);
    if (engine.exhausted || probe.status === 'budget') return false;
    if (probe.status === 'contradiction') return false;
    if (probe.status === 'solved') return true;
    if (probe.changed) return search(engine, grid);
  }
  if (engine.lineBranch) {
    const branch = pickBranch(engine, grid, BRANCH_CAP);
    if (branch.placements !== null) {
      for (const placement of branch.placements) {
        const next = grid.slice();
        applyPlacement(next, engine.puzzle.width, branch.isRow, branch.index, placement);
        if (search(engine, next)) {
          grid.set(next);
          return true;
        }
        if (engine.exhausted) return false;
      }
      return false;
    }
    const cell = branch.firstUnknown;
    if (cell < 0) return false;
    for (const value of [FILLED, EMPTY]) {
      const next = grid.slice();
      next[cell] = value;
      if (search(engine, next)) {
        grid.set(next);
        return true;
      }
      if (engine.exhausted) return false;
    }
    return false;
  }
  const cell = branchCell(engine.puzzle, grid);
  if (cell < 0) return false;
  for (const value of [FILLED, EMPTY]) {
    const next = grid.slice();
    next[cell] = value;
    if (search(engine, next)) {
      grid.set(next);
      return true;
    }
    if (engine.exhausted) return false;
  }
  return false;
}

export interface SolveStats {
  workPropagate: number;
  workRootProbe: number;
  workSearch: number;
  nodes: number;
  unknownAfterPropagate: number;
  unknownAfterRootProbe: number;
}

export interface SolveResult {
  grid: Uint8Array;
  solved: boolean;
  work: number;
  stats: SolveStats;
}

export interface SolveOptions {
  /** Probe at the root until a pass moves nothing. Default true. */
  rootProbe?: boolean;
  /** Branch on whole line placements when a line has few of them. Default true. */
  lineBranch?: boolean;
  /** Probe at a search node when at most this many cells are unknown. Default 120. */
  nodeProbeBelow?: number;
}

/**
 * Solve one puzzle within `workLimit` line solves. The grid is propagated,
 * optionally probed at the root until a full pass moves nothing, then the
 * search finishes the rest. When the budget runs out or the search fails,
 * the best grid so far is returned with solved false; the caller writes its
 * unknown cells as empty.
 */
export function solvePuzzle(
  puzzle: Puzzle,
  workLimit: number,
  options: SolveOptions = {},
): SolveResult {
  const work: Work = { used: 0, limit: workLimit };
  const engine = makeEngine(
    puzzle,
    work,
    options.lineBranch !== false,
    options.nodeProbeBelow ?? 120,
  );
  const grid = new Uint8Array(puzzle.width * puzzle.height);
  const stats: SolveStats = {
    workPropagate: 0,
    workRootProbe: 0,
    workSearch: 0,
    nodes: 0,
    unknownAfterPropagate: 0,
    unknownAfterRootProbe: 0,
  };
  const first = propagate(engine, grid);
  stats.workPropagate = work.used;
  stats.unknownAfterPropagate = countUnknown(grid);
  if (first === 'solved') return { grid, solved: true, work: work.used, stats };
  if (first === 'contradiction' || first === 'budget') {
    return { grid, solved: false, work: work.used, stats };
  }
  if (options.rootProbe !== false) {
    // Probing runs while it is productive: a pass that settles almost
    // nothing costs far more than it is worth, so the loop stops there and
    // the search keeps the rest of the budget. A productive probe may run
    // several passes to finish the job.
    const probeCap = work.used + 100000;
    let passes = 0;
    for (;;) {
      if (passes >= 8 || engine.work.used >= probeCap) break;
      const unknownBefore = countUnknown(grid);
      const workBefore = work.used;
      passes++;
      const probe = probePass(engine, grid, probeCap);
      if (probe.status === 'solved') {
        stats.workRootProbe = work.used - stats.workPropagate;
        stats.unknownAfterRootProbe = 0;
        return { grid, solved: true, work: work.used, stats };
      }
      if (probe.status === 'contradiction' || probe.status === 'budget') {
        stats.workRootProbe = work.used - stats.workPropagate;
        stats.unknownAfterRootProbe = countUnknown(grid);
        return { grid, solved: false, work: work.used, stats };
      }
      if (!probe.changed) break;
      const again = propagate(engine, grid);
      if (again === 'solved') {
        stats.workRootProbe = work.used - stats.workPropagate;
        stats.unknownAfterRootProbe = 0;
        return { grid, solved: true, work: work.used, stats };
      }
      if (again !== 'stuck') {
        stats.workRootProbe = work.used - stats.workPropagate;
        stats.unknownAfterRootProbe = countUnknown(grid);
        return { grid, solved: false, work: work.used, stats };
      }
      // A pass that settles almost nothing for real work is unproductive:
      // stop probing and let the search have the rest of the budget. The
      // test is a rate, not a count: a productive probe settles roughly a
      // cell per few dozen line solves, while a trickle settles one per
      // several hundred and never finishes.
      const settled = unknownBefore - countUnknown(grid);
      if (settled * 300 < work.used - workBefore) break;
    }
    stats.workRootProbe = work.used - stats.workPropagate;
    stats.unknownAfterRootProbe = countUnknown(grid);
  }
  const solved = search(engine, grid);
  stats.workSearch = work.used - stats.workPropagate - stats.workRootProbe;
  stats.nodes = engine.nodes;
  return { grid, solved, work: work.used, stats };
}

/** Render a grid as the answer file: '#' filled, '.' anything else, one line a row. */
export function renderGrid(puzzle: Puzzle, grid: Uint8Array): string {
  const { width: W, height: H } = puzzle;
  const lines: string[] = [];
  for (let y = 0; y < H; y++) {
    let row = '';
    for (let x = 0; x < W; x++) row += grid[y * W + x] === FILLED ? '#' : '.';
    lines.push(row);
  }
  return lines.join('\n') + '\n';
}
