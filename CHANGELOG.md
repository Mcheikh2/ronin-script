# Changelog

All notable changes. The format follows Keep a Changelog; versions follow Semantic Versioning.

## [0.1.0] - 2026-12-25

First version, built as experiment E03 of RONIN Labs.

### Added

- Language: `let`, `fn`, closures that capture values, lists, maps, `if`/`else`, `while`, `for ... in`
  over ranges, lists, strings and maps, `and`/`or`/`not`, compound assignment, 26 built-in functions,
  `use` declarations for host capabilities.
- Front end: lexer with implicit semicolons and refused unsafe characters, Pratt parser with nesting and
  height limits, resolver with "did you mean" hints, diagnostics with source spans and code frames.
- Bytecode compiler and stack VM: fuel checked before every instruction (flat and weighted cost models),
  resumable `out_of_fuel`, deterministic memory model with an exact reachability walk, capability linking
  and copy-only host boundary, seeded `rand`, call-depth and stack limits.
- Debugger: line breakpoints, step into, over and out, `inspect()` of frames, locals, captures and globals.
- Tree-walking interpreter of the same language, used as the baseline and as a differential oracle.
- Tests: 202 (semantics on both engines, limits, capabilities, security, debugger, determinism, fuzz,
  differential, examples, playground server).
- Experiments A to G with `npm run experiments`, writing `docs/RESULTS.md`, `docs/charts/` and
  `results/results.json`.
- Browser playground on 127.0.0.1:47380 with examples, breakpoints, stepping, frames, bytecode and a mock
  grid world; static server with a strict Content-Security-Policy.
- Documentation: README, language reference, explanation, decisions, Agent Arena comparison, screenshots.
- Release script writing archives, `SHA256SUMS.txt` and `BUILD.txt`.

### Fixed during development

- Fuel charged before a runtime error inside a built-in or a memory reservation was given back, so a
  budget equal to the reported fuel did not reproduce the error (D-015).
- Resuming a paused, expensive instruction with too little fuel redid its checks each time (D-014).
