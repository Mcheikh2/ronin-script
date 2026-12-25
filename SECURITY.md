# Security policy

Ronin Script exists to run untrusted scripts safely, so a way around its limits is a security bug.

## In scope

* A script that runs past its fuel budget, or a run whose reported fuel differs from what it needed.
* A script that holds more reachable data than its memory limit allows, or makes the host allocate without
  bound inside one instruction.
* A script that reaches any host function, object or prototype it was not granted, or keeps a reference to
  host data after a capability call returns.
* Any input (source text, host values, debugger calls) that makes the library throw instead of returning a
  diagnostic or a result, overflows the host stack, or hangs the compiler.
* Different results for the same program, seed and fuel.
* The playground server serving anything outside its `dist/` folder, answering on an address other than
  127.0.0.1, or accepting another Host header.

## Out of scope

* What a granted capability does: a host function runs with the host's authority.
* Timing side channels: scripts run on the host's thread.
* A host that declares a low fuel cost for an expensive capability.

## Reporting

Please do not describe the problem in a public issue. Open an issue that says only that you have a security
report and asks the maintainers for a private channel; a maintainer will reply there. Include, once private:
the script, the host options (fuel, memory limit, cost model, capabilities), what you expected and what
happened. A failing test is the best report.

## Supported versions

Only the latest commit on the main branch. This is an experiment (version 0.1.0); there are no maintained
release branches.

## Hardening already in place

The test suite checks each of these: fuel exactness under both cost models, memory limits including
cycles, the copy boundary (functions, cycles, depth, size, `__proto__` keys), refused characters (control
characters and bidirectional overrides), nesting and expression-height limits, call depth, string length,
and the playground server's Host check, methods, traversal and dotfile refusals. The fuzz campaign in
`docs/RESULTS.md` ran 12,000 programs with no invariant broken; that is evidence, not proof.
