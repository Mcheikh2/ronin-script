# Ronin Script (E03): status

Updated 2026-12-25. Status: **alpha**.

Everything the brief asks for is built, tested and measured on one machine (AMD Ryzen 9 7900X,
Windows 11, Node 24.21.0). It is alpha, not "usable", because no real game or agent host uses it yet,
nothing was run on another OS, CPU or Node version, the CI workflow has never run, and the API may change.

## Done

- Language, lexer, Pratt parser, resolver, bytecode compiler and stack VM with exact, resumable fuel
  (flat and weighted cost models), a deterministic memory limit, capabilities, determinism, a line
  debugger, and error messages with source spans and hints.
- Tree-walking interpreter of the same language (baseline and differential oracle).
- 202 tests, all passing (`npm test`; last run in `tests/last-run.txt`).
- Experiments A to G (`npm run experiments`): results in `docs/RESULTS.md`, `results/results.json` and
  three charts. Highlights: VM 1.40x to 4.61x the tree-walker's speed (geometric mean 2.31x); fuel exact in
  800/800 runs and 3,133/3,133 sliced runs; weighted fuel within 3.1x of the median time per unit (4.1x on
  a validation set); memory model 0.30x to 3.39x of V8's heap per value; 12,000 fuzzed programs with no
  invariant broken; 1,842/1,842 programs agreed on both engines; 4/4 processes deterministic.
- Playground on 127.0.0.1:47380 in the printed-manual art direction; 10 screenshots in `docs/screenshots/`.
- Agent Arena comparison: `docs/AGENT-ARENA.md` (inform, not replace).
- Documentation and the open-source package; release archives in `builds/ronin-script/`
  (`npm run release -- --out ../../builds/ronin-script`, record in `BUILD.txt`).
- Fresh-clone check: install, tests, typecheck, playground on another port, examples, quick experiments
  and release all ran from a clean clone.

## Not done or not tested

- Not tested: Linux, macOS, arm64, Node versions other than 24.21.0, Firefox and Safari; the CI workflow.
- Missing: a package registry release; a size-based fuel charge for converting capability results.

## Next steps

See `ROADMAP.md`: run the suite on other platforms, charge capability results by size, code-point
strings, VM snapshots, and a GDScript port of the debugger and memory walk for Agent Arena.
