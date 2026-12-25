# Ronin Script (E03): status

Updated 2026-12-25, after the independent review. Status: **alpha**. Review verdict: verified with issues
([VERIFICATION.md](VERIFICATION.md)).

Everything the brief asks for is built, tested and measured on one machine (AMD Ryzen 9 7900X,
Windows 11, Node 24.21.0). It is alpha, not "usable", because no real game or agent host uses it yet,
nothing was run on another OS, CPU or Node version, the CI workflow has never run, and the API may change.

## Done

- Language, lexer, Pratt parser, resolver, bytecode compiler and stack VM with exact, resumable fuel
  (flat and weighted cost models), a deterministic memory limit, capabilities, determinism, a line
  debugger, and error messages with source spans and hints.
- Tree-walking interpreter of the same language (baseline and differential oracle).
- 236 tests, all passing (`npm test`; last run in `tests/last-run.txt`), 34 of them added by the review.
- Experiments A to G (`npm run experiments`, run again by the review at commit 8b0d1ba): results in
  `docs/RESULTS.md`, `results/results.json` and three charts. Highlights: VM 1.30x to 4.24x the
  tree-walker's speed (geometric mean 2.24x); fuel exact in 814/814 runs and 3,175/3,175 sliced runs;
  weighted fuel within 2.9x of the median time per unit (5.1x on a validation set); memory model 0.19x to
  3.44x of V8's heap per value; 12,000 fuzzed programs with no invariant broken; 1,841/1,841 programs
  agreed on both engines; 4/4 processes deterministic.
- Independent review (2026-12-25): defects found and fixed, each held by a test unless noted: separate
  copies of long strings hidden from the memory limit and slow walks over long strings (D-020), unpaid work in
  `str`, `split` and capability argument copies (D-021), non-linear string search and `index_of` over lists
  (D-022), map keys long enough that V8 hashes them alike (D-023), a rejected Promise from a capability ending
  the host process (D-024), and a playground file read error ending the server (checked by hand).
- Playground on 127.0.0.1:47380 in the printed-manual art direction; 13 screenshots in `docs/screenshots/`
  (10 from the builder, 06 to 10 recaptured after the review's run, and 3 from the review).
- Agent Arena comparison: `docs/AGENT-ARENA.md` (inform, not replace).
- Documentation and the open-source package; release archives in `builds/ronin-script/`, rebuilt by the
  review from its final commit (`npm run release -- --out ../../builds/ronin-script`, record in `BUILD.txt`).
- Fresh-clone check: install, tests, typecheck, playground on another port, examples, quick experiments
  and release all ran from a clean clone; the review repeated install, tests, typecheck, examples and the
  playground from its own clean clone.

## Not done or not tested

- Not tested: Linux, macOS, arm64, Node versions other than 24.21.0, Firefox and Safari; the CI workflow.
- Missing: a package registry release; a size-based fuel charge for converting capability results and for
  copying the final value of `run()` and `call()` to the host.
- Open issues from the review (VERIFICATION.md): a long string counts once per slot that holds it, so a
  1,048,576-character string passed down two calls runs out of the default 8 MiB (the price of the D-020
  fix); separate copies of strings of up to 12 characters still count once (about 5x the limit in real
  memory); a run stopped inside `str`, `split` or a capability copy did up to twice its remaining fuel of
  unpaid work; timings come from one busy machine.

## Next steps

See `ROADMAP.md`: run the suite on other platforms, charge capability results and final values by size,
code-point strings, VM snapshots, and a GDScript port of the debugger and memory walk for Agent Arena.
