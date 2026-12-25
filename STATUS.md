# Ronin Script (E03): status

Updated 2026-12-25. Status: **incomplete** (work has just started).

## Plan

1. Research competitors and prior work (research/ronin-script.md in the studio root).
2. ARCHITECTURE.md: modules, data flow, key decisions.
3. Front end: lexer with source spans, Pratt parser, resolver with clear diagnostics.
4. Compiler to bytecode and a stack VM: fuel, deterministic memory accounting, capabilities, call-depth limit.
5. Debugger: line breakpoints, step into/over/out, inspect frames and locals.
6. Tree-walking interpreter of the same language as the measured baseline.
7. Tests: unit, determinism, fuzz (random programs never crash the host or escape budgets), differential (VM vs tree-walker).
8. Experiments that write docs/RESULTS.md: ops/s, fuel accuracy, memory per value.
9. Browser playground on 127.0.0.1:47380 in the printed-manual art direction; screenshots.
10. Open-source package, Agent Arena comparison, release artifacts in builds/ronin-script/.

## Next steps

- Research, then the front end.
