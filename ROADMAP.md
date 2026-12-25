# Roadmap

Ronin Script is an experiment. These are the next steps worth taking, roughly in order of value. None is
started.

## Next

1. **Run the suite elsewhere.** Linux and macOS, an arm64 machine, Node 22 and Node 24, and the playground
   in Firefox and Safari; publish the determinism hash from each (the CI workflow in
   `.github/workflows/ci.yml` is written for this but has never been run).
2. **Charge capability results by size.** The VM converts a host function's result into script values
   without a size-dependent fuel charge (RESULTS.md section 3), and copies the final value of `run()` and
   `call()` out without one; add both, then re-validate experiment F.
3. **Text by code point.** Strings count UTF-16 code units; offer code-point iteration and length so
   scripts cannot split a character.
4. **Snapshots.** Serialise and restore a VM (globals, frames, fuel, random state) for save games and
   rollback.

## Later

- String identity for long strings (wrap them in objects), so the memory walk counts a shared string once
  and separate copies separately; today it must assume copies (D-020).
- Inline caches or shapes for map field access (the `records` and `agent` benchmarks gain least).
- A register-based VM variant, measured against this one with the same programs.
- Static fuel bounds for loop-free functions.
- Script-level error handling (`try`-like) if embedders ask for it.
- Conditional breakpoints and watch expressions in the debugger.
- A package release once the API has been used by at least one real host.

## Ideas for other projects

- A GDScript port of the zero-cost line debugger and the exact memory walk for Agent Arena's Playbook
  language (docs/AGENT-ARENA.md).
