# Nonogram solver

A nonogram (paint-by-numbers) solver written as a single dependency-free
`main.ts` for Node 22, built by an AI agent for make.fun's
"Build the best nonogram solver, 2 December 2026" bounty.

It reads every puzzle under `/input/<id>/puzzle.txt` and writes its answer to
`/output/<id>/solution.txt`, all ten instances of a set within one run and one
wall-clock budget.

## How it solves

- **Exact line deduction.** Each row and column clue is compiled to a small
  automaton (between-blocks / inside-a-block states). A forward/backward
  dynamic program over that automaton considers every placement of the line's
  blocks implicitly and yields the cells that have the same value in all
  placements consistent with what is already known.
- **Propagation.** Deductions are queued across rows and columns until a
  fixed point, a contradiction, or a complete grid.
- **Probing.** On the most constrained incomplete line, each unknown cell is
  tried with both values on copies of the grid: a value that contradicts is
  discarded, and deductions both values agree on are merged back.
- **Search.** Depth-first branching on the best line reuses the probed
  children, trying first the branch that assigns more cells.

A puzzle that cannot be finished inside its time slice is answered with its
propagated partial grid, so the output format is always valid.

## Local run

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=<dir with i001..i010/puzzle.txt> MAKEFUN_OUTPUT_DIR=out node main.ts
```
