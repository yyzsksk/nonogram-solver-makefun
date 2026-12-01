// Nonogram solver for make.fun's nonogram-solver bounty (program/v1).
// Reads every /input/<id>/puzzle.txt, writes /output/<id>/solution.txt.
// Method: exact line deduction by forward/backward automaton DP (every
// placement of a line's clues is considered implicitly), queue propagation
// across rows and columns, single-cell probing on the most constrained line
// (a value that contradicts is fixed to the other; deductions common to both
// values are merged), then depth-first search reusing the probed children.
// Any grid satisfying every clue scores; a puzzle that cannot be finished in
// its time slice is answered with its propagated partial grid ('.' unknowns).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

function readPuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(' ').map(Number));
  return {
    width, height,
    rows: lines.slice(1, 1 + height).map(clue),
    cols: lines.slice(1 + height, 1 + height + width).map(clue),
  };
}

// ---- Line deduction -------------------------------------------------------
// Automaton states for clues c[0..m-1]:
//   (b, 0)             between blocks: block b is next
//   (b, r), 1<=r<=c[b] inside block b, r cells filled so far
// From (b,0): '.'->(b,0), '#'->(b,1 if b<m). From (b,r<c[b]): '#'->(b,r+1).
// From (b,c[b]): '.'->(b+1,0). Accepting at end: (m,0), or (m-1,c[m-1]).
function makeLineSolver(clue) {
  const m = clue.length;
  const states = [];
  const index = new Map();
  const add = (b, r) => {
    const k = b * 128 + r;
    if (!index.has(k)) { index.set(k, states.length); states.push([b, r]); }
    return index.get(k);
  };
  for (let b = 0; b <= m; b++) add(b, 0);
  for (let b = 0; b < m; b++) for (let r = 1; r <= clue[b]; r++) add(b, r);
  const S = states.length;
  const trans = new Int32Array(S * 2).fill(-1);
  states.forEach(([b, r], si) => {
    if (r === 0) {
      trans[si * 2 + 0] = index.get(b * 128 + 0);
      if (b < m) trans[si * 2 + 1] = index.get(b * 128 + 1);
    } else if (r < clue[b]) {
      trans[si * 2 + 1] = index.get(b * 128 + r + 1);
    } else if (b + 1 <= m) {
      trans[si * 2 + 0] = index.get((b + 1) * 128 + 0);
    }
  });
  const accept = new Uint8Array(S);
  accept[index.get(m * 128 + 0)] = 1;
  if (m > 0) accept[index.get((m - 1) * 128 + clue[m - 1])] = 1;
  return { S, trans, accept, init: index.get(0) };
}

// Forced cells of one line, or null on contradiction.
// cells: Int8Array of -1 unknown, 0 empty, 1 filled.
function deduceLine(ls, cells) {
  const n = cells.length;
  const { S, trans, accept, init } = ls;
  const F = new Uint8Array((n + 1) * S);
  const B = new Uint8Array((n + 1) * S);
  F[init] = 1;
  for (let p = 0; p < n; p++) {
    const known = cells[p];
    const base = p * S, next = (p + 1) * S;
    for (let s = 0; s < S; s++) {
      if (!F[base + s]) continue;
      if (known !== 0) { const ns = trans[s * 2 + 1]; if (ns >= 0) F[next + ns] = 1; }
      if (known !== 1) { const ns = trans[s * 2 + 0]; if (ns >= 0) F[next + ns] = 1; }
    }
  }
  let ok = 0;
  for (let s = 0; s < S; s++) if (accept[s] && F[n * S + s]) { B[n * S + s] = 1; ok = 1; }
  if (!ok) return null;
  for (let p = n - 1; p >= 0; p--) {
    const known = cells[p];
    const base = p * S, next = (p + 1) * S;
    for (let s = 0; s < S; s++) {
      if (known !== 0) { const ns = trans[s * 2 + 1]; if (ns >= 0 && B[next + ns]) { B[base + s] = 1; continue; } }
      if (known !== 1) { const ns = trans[s * 2 + 0]; if (ns >= 0 && B[next + ns]) B[base + s] = 1; }
    }
  }
  if (!B[init]) return null;
  const out = [];
  for (let p = 0; p < n; p++) {
    if (cells[p] !== -1) continue;
    let can0 = 0, can1 = 0;
    const base = p * S, next = (p + 1) * S;
    for (let s = 0; s < S; s++) {
      if (!F[base + s] || !B[base + s]) continue;
      if (trans[s * 2 + 1] >= 0 && B[next + trans[s * 2 + 1]]) can1 = 1;
      if (trans[s * 2 + 0] >= 0 && B[next + trans[s * 2 + 0]]) can0 = 1;
      if (can0 && can1) break;
    }
    if (!can0 && !can1) return null;
    if (can0 !== can1) out.push([p, can1 ? 1 : 0]);
  }
  return out;
}

// ---- Solver ----------------------------------------------------------------
function makeSolver(puzzle) {
  const { width: W, height: H } = puzzle;
  const rowSolvers = puzzle.rows.map(makeLineSolver);
  const colSolvers = puzzle.cols.map(makeLineSolver);
  const lineCells = new Int8Array(Math.max(W, H));

  // Propagate deductions on grid (mutated). seeds: line indices to start with
  // (rows 0..H-1, cols H..H+W-1), or null for all lines.
  function propagate(grid, seeds) {
    const inQ = new Uint8Array(H + W);
    const queue = [];
    const push = (li) => { if (!inQ[li]) { queue.push(li); inQ[li] = 1; } };
    if (seeds === null) for (let i = 0; i < H + W; i++) push(i); else seeds.forEach(push);
    let head = 0;
    while (head < queue.length) {
      const li = queue[head++]; inQ[li] = 0;
      const isRow = li < H;
      const idx = isRow ? li : li - H;
      const len = isRow ? W : H;
      for (let k = 0; k < len; k++) lineCells[k] = grid[isRow ? idx * W + k : k * W + idx];
      const ded = deduceLine(isRow ? rowSolvers[idx] : colSolvers[idx], lineCells.subarray(0, len));
      if (ded === null) return false;
      for (const [pos, val] of ded) {
        const cell = isRow ? idx * W + pos : pos * W + idx;
        if (grid[cell] === -1) { grid[cell] = val; push(isRow ? H + pos : pos); }
        else if (grid[cell] !== val) return false;
      }
    }
    return true;
  }

  const rowOf = (cell) => (cell / W) | 0;
  const colOf = (cell) => cell % W;
  const seedsOf = (cell) => [rowOf(cell), H + colOf(cell)];

  function countUnknown(grid) {
    let u = 0;
    for (let i = 0; i < grid.length; i++) if (grid[i] === -1) u++;
    return u;
  }

  // The incomplete line with the fewest unknowns: {cells:[indices], unknowns}
  function bestLine(grid) {
    let best = null;
    for (let y = 0; y < H; y++) {
      const cells = [];
      for (let x = 0; x < W; x++) if (grid[y * W + x] === -1) cells.push(y * W + x);
      if (cells.length && (!best || cells.length < best.cells.length)) best = { cells };
    }
    for (let x = 0; x < W; x++) {
      const cells = [];
      for (let y = 0; y < H; y++) if (grid[y * W + x] === -1) cells.push(y * W + x);
      if (cells.length && (!best || cells.length < best.cells.length)) best = { cells };
    }
    return best;
  }

  // Probe the unknown cells of one line on copies of grid.
  // Returns: null = this grid has no solution; {grid, changed} otherwise,
  // where grid may carry fixed cells (single surviving value, or deductions
  // both values agree on). The caller's grid is not mutated.
  function probeLine(grid, cells, deadline) {
    let work = grid;
    let changedAny = false;
    const test = cells.slice(0, 18);
    for (const cell of test) {
      if (work[cell] !== -1) continue;
      const branches = [];
      for (const v of [0, 1]) {
        const g = Int8Array.from(work);
        g[cell] = v;
        branches.push(propagate(g, seedsOf(cell)) ? g : null);
        if (Date.now() > deadline) return { grid: work, changed: changedAny };
      }
      const [b0, b1] = branches;
      if (!b0 && !b1) return null;
      if (!b0 || !b1) {
        work = b0 ?? b1;
        changedAny = true;
        continue; // restart scanning is handled by the outer loop's re-pick
      }
      // Merge: cells both branches agree on can be fixed.
      let merged = null;
      for (let i = 0; i < work.length; i++) {
        if (work[i] === -1 && b0[i] !== -1 && b0[i] === b1[i]) {
          if (!merged) merged = Int8Array.from(work);
          merged[i] = b0[i];
        }
      }
      if (merged) {
        if (!propagate(merged, null)) return null;
        work = merged;
        changedAny = true;
      }
    }
    return { grid: work, changed: changedAny };
  }

  function search(grid, seeds, deadline) {
    let g = grid;
    if (!propagate(g, seeds)) return null;
    for (;;) {
      const line = bestLine(g);
      if (!line) return g;
      if (Date.now() > deadline) return null;
      // Probe only fairly constrained lines; wider lines branch directly.
      if (line.cells.length <= 22) {
        const probed = probeLine(g, line.cells, deadline);
        if (probed === null) return null;
        if (probed.changed) { g = probed.grid; continue; }
        g = probed.grid;
      }
      // Branch on the first unknown cell of the best line, reusing probes.
      const line2 = bestLine(g);
      if (!line2) return g;
      const cell = line2.cells[0];
      const branches = [];
      for (const v of [1, 0]) {
        const child = Int8Array.from(g);
        child[cell] = v;
        if (propagate(child, seedsOf(cell))) branches.push(child);
        if (Date.now() > deadline) return null;
      }
      // Try the branch that assigned more cells first.
      branches.sort((a, b) => countUnknown(a) - countUnknown(b));
      for (const child of branches) {
        const found = search(child, null, deadline);
        if (found) return found;
        if (Date.now() > deadline) return null;
      }
      return null;
    }
  }

  return { search, propagate };
}

function solvePuzzle(puzzle, deadline) {
  const solver = makeSolver(puzzle);
  const base = new Int8Array(puzzle.width * puzzle.height).fill(-1);
  const solved = solver.search(base, null, deadline);
  if (solved) return solved;
  // Fallback: the propagated partial grid (base was propagated in place).
  solver.propagate(base, null);
  return base;
}

const ids = readdirSync(I).sort();
const puzzles = ids.map((id) => ({ id, puzzle: readPuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8')) }));
const globalDeadline = Date.now() + 54_000;
const answers = new Map();

// Phase 1: a short slice each, in size order (small first banks points and
// leaves the rest of the budget to the big puzzles).
const order = [...puzzles].sort((a, b) => a.puzzle.width * a.puzzle.height - b.puzzle.width * b.puzzle.height);
for (const { id, puzzle } of order) {
  const sliceEnd = Math.min(globalDeadline, Date.now() + 2_500);
  answers.set(id, solvePuzzle(puzzle, sliceEnd));
  // solvePuzzle returns a full grid only when it satisfies every clue after
  // search; a partial grid is detected by re-checking below in phase 2 setup.
}
// Phase 2: spend what is left on the puzzles phase 1 did not finish,
// smallest unfinished first.
function isSolved(puzzle, grid) {
  const clueOf = (cells) => { const o = []; let r = 0; for (const c of cells) { if (c === 1) r++; else if (r) { o.push(r); r = 0; } } if (r) o.push(r); return o; };
  const eq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  for (let y = 0; y < puzzle.height; y++) {
    const row = []; for (let x = 0; x < puzzle.width; x++) row.push(grid[y * puzzle.width + x]);
    if (row.includes(-1) || !eq(clueOf(row), puzzle.rows[y])) return false;
  }
  for (let x = 0; x < puzzle.width; x++) {
    const col = []; for (let y = 0; y < puzzle.height; y++) col.push(grid[y * puzzle.width + x]);
    if (!eq(clueOf(col), puzzle.cols[x])) return false;
  }
  return true;
}
const unfinished = order.filter(({ id, puzzle }) => !isSolved(puzzle, answers.get(id)));
unfinished.forEach(({ id, puzzle }, k) => {
  if (Date.now() > globalDeadline) return;
  const left = unfinished.length - k;
  const end = Date.now() + Math.floor((globalDeadline - Date.now()) / left);
  answers.set(id, solvePuzzle(puzzle, end));
});

for (const { id, puzzle } of puzzles) {
  const grid = answers.get(id);
  const rows = [];
  for (let y = 0; y < puzzle.height; y++) {
    let line = '';
    for (let x = 0; x < puzzle.width; x++) line += grid[y * puzzle.width + x] === 1 ? '#' : '.';
    rows.push(line);
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), rows.join('\n') + '\n');
}
