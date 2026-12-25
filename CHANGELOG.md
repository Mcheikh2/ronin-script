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
- Tests: 236 (semantics on both engines, limits, capabilities, security, debugger, determinism, fuzz,
  differential, examples, playground server, and the review's attacks).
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

### Fixed by the independent review (2026-12-25)

Version 0.1.0 had not been published when the review ran; the archives in `builds/ronin-script/` were
rebuilt from the reviewed source. Details, with times before and after, in `VERIFICATION.md`.

- Memory: equal strings counted once, so a script could hold hundreds of separate copies of a long string
  under one limit (300 copies of 1 MiB of text under an 8 MiB limit). Strings over 12 characters now count
  once per reference (D-020), which also removed slow heap walks over long strings. Trade-off: a very long
  string held in several places, function arguments included, counts several times.
- Fuel: `str`, `split` and the copies of a capability's arguments did work they did not pay for (up to
  about a million ns per unit). They now count their work and stop at twice the fuel left, pausing before
  the instruction (D-021).
- Fuel: string search was charged at the comparison rate while V8's search is not linear for needles over
  250 characters (33,008 ns per unit). Search now has its own rates, long needles are searched by
  Knuth-Morris-Pratt, and `index_of` over a list pays for the characters it compares (D-022).
- Map keys are at most 4,096 characters: longer keys all hash alike in V8, and lookups among them took
  12,440 ns per unit (D-023). New compile error `key-too-long`.
- A capability that returned a Promise which later rejected ended the host process; the rejection is now
  handled and the value refused (D-024).
- Playground server: a file that failed while it was read (locked by another program) ended the server
  with an unhandled stream error; now only that reply is cut short.
- A duplicate map key in a literal is quoted through `printable()` in its error message.
