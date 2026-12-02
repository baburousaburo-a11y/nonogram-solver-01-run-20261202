// Exact solver for a single nonogram line.
//
// A line is a row of cells, each 0 (unknown), 1 (filled) or 2 (empty), together with
// its clue: the lengths of the filled blocks in order, an empty array for a line
// with no filled cell at all.
//
// solveLine weighs every placement of the clue's blocks that fits the line's
// known cells. It writes into `out` the value each cell takes in every such
// placement, leaving 0 where placements disagree, and reports false when no
// placement fits at all (the line contradicts its clue).
//
// The weighing is two dynamic programs. `fwd[j][i]` says whether the first j
// blocks fit inside the prefix ending at i; `bwd[j][i]` says whether blocks
// j onwards fit inside the suffix starting at i. A cell may stay empty when
// some split of the blocks leaves it between two of them, and may be filled
// when some block can be placed to cover it with the blocks before and after
// fitting on either side. Prefix sums over the known cells answer, in constant
// time, whether a stretch holds a filled or an empty cell.
//
// All tables live in a reusable LineScratch, so solving a line allocates
// nothing: the solver runs hundreds of thousands of line solves per puzzle.

export const UNKNOWN = 0;
export const FILLED = 1;
export const EMPTY = 2;

/** Reusable scratch tables for one line solve, sized for the longest line. */
export interface LineScratch {
  emptyBefore: Int32Array;
  filledBefore: Int32Array;
  fwd: Uint8Array;
  bwd: Uint8Array;
  mayEmpty: Uint8Array;
  fillCover: Int32Array;
}

export function makeLineScratch(maxLen: number, maxBlocks: number): LineScratch {
  return {
    emptyBefore: new Int32Array(maxLen + 1),
    filledBefore: new Int32Array(maxLen + 1),
    fwd: new Uint8Array((maxBlocks + 1) * (maxLen + 1)),
    bwd: new Uint8Array((maxBlocks + 1) * (maxLen + 2)),
    mayEmpty: new Uint8Array(maxLen),
    fillCover: new Int32Array(maxLen + 1),
  };
}

/**
 * Solve one line exactly. `line` and `out` are both `line.length` long; `clue`
 * holds the block lengths; `s` is scratch sized for at least this line.
 * Returns false on contradiction, true otherwise.
 */
export function solveLine(
  line: Uint8Array,
  clue: number[],
  out: Uint8Array,
  s: LineScratch,
): boolean {
  const L = line.length;
  const k = clue.length;
  const { emptyBefore, filledBefore, fwd, bwd, mayEmpty, fillCover } = s;

  // Prefix counts of known cells, so "does [a, b) hold an empty/filled cell?"
  // is a subtraction.
  emptyBefore[0] = 0;
  filledBefore[0] = 0;
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }
  const hasEmpty = (a: number, b: number): boolean => emptyBefore[b]! - emptyBefore[a]! > 0;
  const hasFilled = (a: number, b: number): boolean => filledBefore[b]! - filledBefore[a]! > 0;

  // fwd[j * (L + 1) + i]: blocks 0..j-1 fit in [0, i).
  const strideF = L + 1;
  for (let i = 0; i <= L; i++) fwd[i] = hasFilled(0, i) ? 0 : 1;
  // Boundary: no block fits in an empty prefix, so fwd[j][0] is 0 for j >= 1.
  // The scratch is reused across lines, so stale values must be cleared here.
  for (let j = 1; j <= k; j++) fwd[j * strideF] = 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1]!;
    const base = j * strideF;
    const prev = (j - 1) * strideF;
    for (let i = 1; i <= L; i++) {
      // Leave cell i-1 empty and fit the same blocks in [0, i-1).
      let ok = line[i - 1] !== FILLED && fwd[base + i - 1] === 1;
      // Or end block j-1 at i, so it covers [i-len, i).
      if (!ok) {
        const st = i - len;
        if (st >= 0 && !hasEmpty(st, i)) {
          if (j === 1) {
            ok = fwd[st] === 1;
          } else if (st >= 1 && line[st - 1] !== FILLED) {
            ok = fwd[prev + st - 1] === 1;
          }
        }
      }
      fwd[base + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * strideF + L] !== 1) return false;

  // bwd[j * (L + 2) + i]: blocks j..k-1 fit in [i, L). One spare column keeps
  // the "one cell past the end" lookups in bounds.
  const strideB = L + 2;
  for (let i = 0; i <= L; i++) bwd[k * strideB + i] = hasFilled(i, L) ? 0 : 1;
  // Boundary: no block fits in an empty suffix, so bwd[j][L] is 0 for j < k.
  // The scratch is reused across lines, so stale values must be cleared here.
  for (let j = 0; j < k; j++) bwd[j * strideB + L] = 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j]!;
    const base = j * strideB;
    const next = (j + 1) * strideB;
    for (let i = L - 1; i >= 0; i--) {
      // Leave cell i empty and fit the same blocks from i+1 on.
      let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
      // Or start block j at i, so it covers [i, i+len).
      if (!ok) {
        const e = i + len;
        if (e <= L && !hasEmpty(i, e)) {
          if (j === k - 1) {
            ok = bwd[k * strideB + e] === 1;
          } else if (e < L && line[e] !== FILLED) {
            ok = bwd[next + e + 1] === 1;
          }
        }
      }
      bwd[base + i] = ok ? 1 : 0;
    }
  }

  // A cell may be empty when some j blocks fit before it and the rest after it.
  for (let c = 0; c < L; c++) {
    mayEmpty[c] = 0;
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * strideF + c] === 1 && bwd[j * strideB + c + 1] === 1) {
        mayEmpty[c] = 1;
        break;
      }
    }
  }

  // A cell may be filled when some block can be placed over it: the blocks
  // before it fit on the left (past a separator), the block itself covers only
  // cells that may be filled, and the blocks after it fit on the right.
  for (let c = 0; c <= L; c++) fillCover[c] = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j]!;
    for (let st = 0; st + len <= L; st++) {
      if (hasEmpty(st, st + len)) continue;
      const e = st + len;
      const left =
        j === 0 ? fwd[st] === 1 : st >= 1 && line[st - 1] !== FILLED && fwd[j * strideF + st - 1] === 1;
      if (!left) continue;
      const right =
        j === k - 1
          ? bwd[k * strideB + e] === 1
          : e < L && line[e] !== FILLED && bwd[(j + 1) * strideB + e + 1] === 1;
      if (!right) continue;
      fillCover[st]!++;
      fillCover[e]!--;
    }
  }

  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillCover[c]!;
    const mayFill = run > 0;
    const mayBeEmpty = mayEmpty[c] === 1;
    if (!mayFill && !mayBeEmpty) return false;
    out[c] = mayFill && mayBeEmpty ? UNKNOWN : mayFill ? FILLED : EMPTY;
  }
  return true;
}

/** The clue (block lengths) of one solved line of cells. */
export function clueOfLine(cells: Uint8Array): number[] {
  const out: number[] = [];
  let run = 0;
  for (let c = 0; c < cells.length; c++) {
    if (cells[c] === FILLED) {
      run++;
    } else if (run > 0) {
      out.push(run);
      run = 0;
    }
  }
  if (run > 0) out.push(run);
  return out;
}

// ---------------------------------------------------------------------------
// Counting and enumerating a line's placements, for branching on whole lines.
// A placement is the line with every cell decided: each block in place and
// every other cell empty. Counting caps at `cap + 1`, so a line with more
// than `cap` placements reports cap + 1 without enumerating them.
// ---------------------------------------------------------------------------

interface LineDP {
  L: number;
  k: number;
  fwd: Uint8Array;
  bwd: Uint8Array;
  strideF: number;
  strideB: number;
  emptyBefore: Int32Array;
  filledBefore: Int32Array;
}

function computeLineDP(line: Uint8Array, clue: number[]): LineDP {
  const L = line.length;
  const k = clue.length;
  const emptyBefore = new Int32Array(L + 1);
  const filledBefore = new Int32Array(L + 1);
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }
  const strideF = L + 1;
  const fwd = new Uint8Array((k + 1) * strideF);
  for (let i = 0; i <= L; i++) fwd[i] = filledBefore[i]! > 0 ? 0 : 1;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1]!;
    for (let i = 1; i <= L; i++) {
      let ok = line[i - 1] !== FILLED && fwd[j * strideF + i - 1] === 1;
      if (!ok) {
        const st = i - len;
        if (st >= 0 && emptyBefore[i]! - emptyBefore[st]! === 0) {
          if (j === 1) ok = fwd[st] === 1;
          else if (st >= 1 && line[st - 1] !== FILLED) ok = fwd[(j - 1) * strideF + st - 1] === 1;
        }
      }
      fwd[j * strideF + i] = ok ? 1 : 0;
    }
  }
  const strideB = L + 2;
  const bwd = new Uint8Array((k + 1) * strideB);
  for (let i = 0; i <= L; i++) bwd[k * strideB + i] = filledBefore[L]! - filledBefore[i]! > 0 ? 0 : 1;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j]!;
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bwd[j * strideB + i + 1] === 1;
      if (!ok) {
        const e = i + len;
        if (e <= L && emptyBefore[e]! - emptyBefore[i]! === 0) {
          if (j === k - 1) ok = bwd[k * strideB + e] === 1;
          else if (e < L && line[e] !== FILLED) ok = bwd[(j + 1) * strideB + e + 1] === 1;
        }
      }
      bwd[j * strideB + i] = ok ? 1 : 0;
    }
  }
  return { L, k, fwd, bwd, strideF, strideB, emptyBefore, filledBefore };
}

/** How many placements fit the line, capped at cap + 1. */
export function countLinePlacements(line: Uint8Array, clue: number[], cap: number): number {
  const L = line.length;
  const k = clue.length;
  if (k === 0) {
    // Only the all-empty placement fits, and only when nothing is filled.
    for (let i = 0; i < L; i++) if (line[i] === FILLED) return 0;
    return 1;
  }
  const dp = computeLineDP(line, clue);
  const { emptyBefore, fwd, strideF } = dp;
  // cnt[j * (L + 1) + i]: ways to place blocks 0..j-1 in [0, i), capped.
  const stride = L + 1;
  const cnt = new Float64Array((k + 1) * stride);
  for (let i = 0; i <= L; i++) cnt[i] = dp.filledBefore[i]! > 0 ? 0 : 1;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1]!;
    const base = j * stride;
    const prev = (j - 1) * stride;
    for (let i = 1; i <= L; i++) {
      let total = line[i - 1] !== FILLED ? cnt[base + i - 1]! : 0;
      const st = i - len;
      if (st >= 0 && emptyBefore[i]! - emptyBefore[st]! === 0) {
        if (j === 1) total += cnt[st]!;
        else if (st >= 1 && line[st - 1] !== FILLED) total += cnt[prev + st - 1]!;
      }
      cnt[base + i] = total > cap ? cap + 1 : total;
    }
  }
  void fwd;
  void strideF;
  return Math.min(cnt[k * stride + L]!, cap + 1);
}

/**
 * Every placement of the line's clue, left to right, each a full line with
 * all cells decided. Returns null when there are more than `cap` of them.
 * Assumes at least one placement fits (a propagated grid guarantees it).
 */
export function enumerateLinePlacements(
  line: Uint8Array,
  clue: number[],
  cap: number,
): Uint8Array[] | null {
  const count = countLinePlacements(line, clue, cap);
  if (count > cap) return null;
  if (count === 0) return [];
  const dp = computeLineDP(line, clue);
  const { L, k, fwd, bwd, strideF, strideB, emptyBefore } = dp;
  const out: Uint8Array[] = [];
  const starts = new Int32Array(k);
  const place = (j: number, pos: number): void => {
    if (out.length > cap) return;
    if (j === k) {
      const grid = new Uint8Array(L);
      for (let i = 0; i < L; i++) grid[i] = line[i] === UNKNOWN ? EMPTY : line[i]!;
      for (let b = 0; b < k; b++) {
        const st = starts[b]!;
        for (let c = st; c < st + clue[b]!; c++) grid[c] = FILLED;
      }
      out.push(grid);
      return;
    }
    const len = clue[j]!;
    for (let st = pos; st + len <= L; st++) {
      // The separator before this block must be empty-able.
      if (st > 0 && line[st - 1] === FILLED) continue;
      if (emptyBefore[st + len]! - emptyBefore[st]! > 0) continue;
      const e = st + len;
      const left =
        j === 0 ? fwd[st] === 1 : st >= 1 && line[st - 1] !== FILLED && fwd[j * strideF + st - 1] === 1;
      if (!left) continue;
      const right =
        j === k - 1
          ? bwd[k * strideB + e] === 1
          : e < L && line[e] !== FILLED && bwd[(j + 1) * strideB + e + 1] === 1;
      if (!right) continue;
      starts[j] = st;
      place(j + 1, e + 1);
      if (out.length > cap) return;
    }
  };
  place(0, 0);
  return out;
}
