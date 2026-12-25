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
`docs/RESULTS.md` ran 12,000 programs with no invariant broken; that is evidence, not proof: its memory check
reads the model, so it could not find the separate-copies attack below.

The independent review of 2026-12-25 (`VERIFICATION.md`) found and fixed these, each held by a test in
`tests/review.test.ts` unless noted: separate copies of long strings counted once, and slow heap walks over
long strings (D-020); `str`, `split` and capability argument copies doing unpaid work (D-021); non-linear
string search and `index_of` over lists paying per item (D-022); map keys long enough that V8 hashes them all
alike (D-023); a rejected Promise from a capability ending the host process (D-024); and a playground file read
error ending the server (checked by hand, no automated test).

## Known gaps

* Separate equal strings of up to 12 characters count once in the memory model, so a script can hold about
  5 times its limit in such copies (D-020).
* A run that stops inside `str`, `split` or a capability's argument copy has done up to twice its remaining
  fuel of unpaid work (D-021).
* Copying the final value of `run()` or `call()` out to the host, and converting a capability's result in,
  are not charged fuel by size; both are bounded by `maxHostValueBytes`.
