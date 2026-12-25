# Verification: Ronin Script (E03)

**Verdict:** verified-with-issues. The build, the 202 tests and every published measurement reproduced from
a clean clone of the builder's last commit, but the central claims did not survive attack: a script could
hold hundreds of MiB under an 8 MiB memory limit, several operations took from 23 to about 42,000 times the
published worst time per unit of fuel (26.1 ns), and an async capability could end the host process. The
review fixed all of these in this folder, added 34 tests, re-ran the experiments and rebuilt the release. Two
medium issues remain open, one of them the price of the memory fix (section 6).

- **Reviewer:** verify agent, wave 2 (independent review; roles: research reviewer and defensive security reviewer)
- **Date:** 2026-12-25
- **Reviewed commit:** `3a616e4` (the builder's last). Review commits: `fce2d33`, `4203011`, `8b0d1ba` (code),
  then one commit of results, screenshots and documents; the release in `builds/ronin-script/` was built from
  that final commit (recorded in its `BUILD.txt`).
- **Tests:** 202 of 202 passed on the reviewed commit from a clean clone; 236 of 236 pass after the fixes
  (`npm test`, about 2.5 s; recorded in `tests/last-run.txt`). `npm run typecheck` passes.
- **Status:** the project stays **alpha**.

Everything below was run by the reviewer on the machine described here. Nothing is estimated unless it says
so. Scratch work lived in the git-ignored `.scratch/` folder and was deleted at the end; the scripts that
matter are committed (`experiments/micro/review-attacks.ts`, `tests/review.test.ts`, the review adversaries
in `experiments/lib/adversarial.ts`).

## 1. Environment

| | |
|---|---|
| Machine | AMD Ryzen 9 7900X (24 logical cores), 63.2 GiB, Windows 11 Pro 10.0.26300 x64 |
| Runtime | Node v24.21.0 (V8 13.6), npm 11.6.2, TypeScript 7.1.2 from `npm ci` |
| Load | Other agents' work was running: 19% to 48% CPU from other processes during the later runs. Timings vary by tens of percent between runs; counts and invariants do not. |

## 2. Newcomer path, on a clean clone of the reviewed commit

| Step | Command | Result |
|---|---|---|
| Clone | `git clone` of this folder into `.scratch/clone`, at `3a616e4` | ok |
| Install | `npm ci` | "added 6 packages" |
| Tests | `npm test` | 202 tests, 202 pass, 0 fail |
| Types | `npm run typecheck` | no errors |
| Example | `node examples/embed.ts` | 40 ticks; "Fuel used in all: 10435"; 2608 model bytes |
| Playground | `npm start -- --port 47383` | served on 127.0.0.1:47383 only |
| Server probes | curl | `/` 302, `/playground/` 200; `/..%2f..%2fpackage.json`, `/playground/..%5c..%5cpackage.json`, `/.git/config`, `/playground/%00`, `/C:/Windows/win.ini`, `//etc/passwd`, `/NUL`, `/CON`, `/playground/aux`, `/COM1`, `/LPT1`, `/CONIN$`, `/nul.txt`, `/LICENSE.`, `/LICENSE%20`, `/PLAYGR~1/`, `/index.html::$DATA`, `/playground/CON.html`: all 404, server stayed up. `/%2e%2e/%2e%2e/LICENSE` 200, but it is `dist/`'s own LICENSE (the URL parser resolves the dots inside the root). `Host: evil.example` 421; POST 405 with `Allow: GET, HEAD`; CSP, `nosniff`, `no-referrer`, COOP and CORP same-origin headers present. |
| Experiments | `npm run experiments` in the clone (about 59 s) | "Every invariant held." Section 4 compares it with the published run. |

The quick experiments (`node experiments/run-all.ts --quick`) were not run by the review; the full run was
run four times instead (once on the reviewed commit, three times on the fixed source).

## 3. Features and error paths exercised

- **Playground.** Captures 01 to 05 re-run with `docs/screenshots/steps.json` against the fixed build: the five
  PNGs came out byte-identical to the committed ones. They exercise running an agent, a breakpoint with
  stepping and frames, a compile error with a hint, a runtime error with a stack trace, and out-of-fuel with the
  bytecode view. The review's own capture (`review-copies-out-of-memory.png`) exercises the out-of-memory path
  with a script typed into the editor.
- **Embedding.** `examples/embed.ts` (above); `vm.call()` with per-call fuel in `review-attacks.ts`.
- **Measurement scripts.** `npm run experiments` (all seven experiments), `experiments/micro/review-attacks.ts`
  (new), and scratch probes for V8's string search, KMP, memory per copy, walks and slicing.
- **Error paths.** Every kind in the attacks: `out_of_fuel` pauses and resumes, `string-too-long`,
  `out-of-memory`, `value` (key too long), `host` (Promise), compile error `key-too-long`, link errors (tests).
- **Release.** Rebuilt from the final commit (section 9).

## 4. Published claims against the reviewer's runs

| Claim (README, RESULTS) | Builder (run at 252cd6e) | Reviewer on 3a616e4 | Reviewer after fixes, 8b0d1ba (published now) |
|---|---|---|---|
| Speed-up of the VM over the tree-walker | 1.40x to 4.61x, mean 2.31x | 1.40x to 3.94x, mean 2.26x | 1.30x to 4.24x, mean 2.24x |
| Fuel exact at N, stops at N - 1, slices identical | 800/800, 800/800, 3,133/3,133 | identical: 800/800, 800/800, 3,133/3,133 | 814/814, 814/814, 3,175/3,175 (20 adversaries now) |
| Weighted ns per unit: worst, worst/median | 26.1, 3.1x | 26.2, 4.4x | 23.2, 2.9x |
| Weighted spread on 164 validation programs | 4.1x (max 73.3) | 4.4x (max 54.5) | 5.1x (max 67.0) |
| Flat worst ns per unit | 150,125 | 113,331 | 322,581 (a review adversary) |
| Memory model / V8 per value | 0.30x to 3.39x | 0.30x to 3.39x | 0.19x to 3.44x (new rows for copies) |
| Fuzzing, 12,000 programs | 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 |
| Differential agreement | 1,842 of 1,842 | 1,842 of 1,842 | 1,841 of 1,841 |
| Determinism, 4 processes | same hash `6bc88b59...` | same hash `6bc88b59...` | same hash `7b59179c...` (fuel figures in the fingerprints changed with the costs) |
| Capability call, ns | 74 / 115 / 579 | 51 / 71 / 390 | 58 / 83 / 434 |
| Debug build / release | 1.01x to 1.22x | 1.03x to 1.21x | 0.93x to 1.18x |

So every number the builder published reproduced on the builder's commit, within the timing noise of a busy
machine. The claims those numbers were meant to support did not hold under attack: the experiments contained
no program that tried what section 5 lists, and the fuzz campaign's memory check reads the model itself, so
it could not see a script holding more real memory than the model counts.

## 5. Defects found and fixed

Times per unit are from `experiments/micro/review-attacks.ts` (weighted model, median of 5 fresh VMs, one timed
phase each), run on the clean clone of `3a616e4` and on `8b0d1ba`; both runs are captured live in
`docs/screenshots/review-attacks-before.png` and `review-attacks-after.png`. For scale: an ordinary program runs
at 3 to 25 ns per unit.

| # | Severity before the fix | Defect on the reviewed commit | Measured before | After | Fix, decision, test |
|---|---|---|---|---|---|
| R-1 | High | Equal strings counted once by the memory walk, so separate copies were free: 300 copies of a 1,048,576-character string kept under an 8 MiB limit. | finished; V8 heap +298 MiB; 200,000 copies of a 32-character string: 11 MiB real for 1.5 MiB of model | `out-of-memory` in both | Strings over 12 characters count per reference (`src/memory.ts`); D-020; R-1 tests; C has two new rows |
| R-1b | Medium | The walk kept seen strings in a Set; V8 hashes strings over 16,383 characters by length alone, so walks over many long strings of one length were quadratic. | 252 ns/unit (whole run, `review-walk-long-strings`); about 25 ms per walk | 2.6 ns/unit | Long strings no longer enter the Set; D-020 |
| R-2 | High | Map keys of any length: keys over 16,383 characters all collide in V8's hash table. | `has()` among 150 keys of 20,004 characters: 12,440 ns/unit | refused at set-up; keys of 4,096: 18 ns/unit | Keys at most 4,096 characters (literal, assignment, host); D-023; R-2 tests |
| R-3 | High | `str()` built its whole text before charging, and on `string-too-long` charged 3 units for it. | 1,097,467 ns/unit (3.3 ms for 3 units, repeatable once per call) | 16 ns/unit (charged 327,681) | `str` counts as it builds and stops at `stopAt`; D-021; R-3 tests |
| R-4 | Medium | `split()` made every part before checking the fuel. | 1,000,000 parts with 70,000 fuel: 12.5 ms of unpaid work, then a pause | 0.00 ms, then a pause | Parts counted against the fuel first; D-021; R-4 tests |
| R-5 | Medium | A capability's arguments were copied in full before the fuel check. | 16 shared lists, 400 fuel: 17.71 ms of copying, then a pause | 0.13 ms | Copy meter stops at `stopAt`; D-021; R-5 tests |
| R-6 | High | `index_of` over a list charged per item, not for the characters compared. | 3,948 ns/unit | 4 ns/unit | Pays for compared characters; D-022; R-6 tests |
| R-7 | Medium | A capability returning a Promise was refused, but its later rejection was unhandled and ended the Node process. | exit code 1 | `host` error, process carries on | Rejection handled, clearer message; D-024; R-7 tests |
| R-8 | High | String search charged per 128 characters; V8's search is text x needle for needles over 250 characters. | 1,000-character needle: 33,008 ns/unit; 6-character needle: 600; split by a 1,000-character separator: 1,960; one 16,384-character needle in 1,048,576 characters: 3.3 to 3.5 s | 15, 23 and 13 ns/unit; the 16,384-character case 9 ms | Search rates of 1 unit per 8 characters (per 2 over 250), Knuth-Morris-Pratt for long needles; D-022; R-8 tests |
| S-1 | Low | Playground server: a file that failed while it was read (locked by another program) emitted an unhandled stream error and ended the server. | server exited with code 1 (file locked with `FileShare.None` from PowerShell) | that reply is cut short; the next request got 200 | `pipeline()` in `playground/server.ts`; checked by hand only |
| S-2 | Low | A duplicate map key in a literal was quoted raw in the error message (long text, escapes such as bidirectional controls). | raw key in the message | escaped and shortened by `printable()` | `src/parser.ts` |

The fixes keep the engines' agreement and exactness: the exactness experiment covers the new adversaries
(B: 0 violations), and `tests/review.test.ts` checks budget N and N - 1 for `str`, `split`, capability copies
and long-needle searches under both cost models. The stop rule needed one more step: stopping exactly at the fuel
left made a host that feeds one unit at a time retry the work once per unit (a `str()` of 93,272 units took
9.7 s; 606 ms with a margin of 64 units), so the work stops at twice the fuel left plus 64 and the retries double
(13 ms). The threshold of 12 characters for D-020 was chosen by measurement: with 16, separate 16-character
copies held 74 V8 bytes against 8 model bytes; with 12, 42 against 8.

Documents corrected along the way: every figure that cites RESULTS.md now matches the current run (README,
STATUS, DECISIONS, EXPLANATION, ARCHITECTURE, AGENT-ARENA, CONTRIBUTING, the manifest); a wrong cross-reference
in DECISIONS D-001 (D-015 for D-016); the test count (236).

## 6. Open issues

- **Medium.** A string over 12 characters now counts once for every slot that holds it, arguments and locals
  included, because a script cannot tell a shared string from a copy. One 1,048,576-character string passed down
  two calls fails with `out-of-memory` under the default 8 MiB limit, where the reviewed commit finished (a
  262,144-character string fails 16 calls deep, passes at 12); between walks `measureMemory()` can read above the
  limit. It fails closed and stays deterministic. Exact counting needs string identity (D-020, ROADMAP).
- **Medium.** Separate equal strings of up to 12 characters still count once: 42.3 V8 bytes against 8 model
  bytes each (experiment C, 0.19x), so a script can hold about 5 times its memory limit in such copies (D-020).
- **Low.** Copying the final value of `run()` or `call()` out to the host, and converting a capability's result
  in, are not charged fuel by size; both are bounded by `maxHostValueBytes` (0.66 to 1.00 ms measured for a value
  just under the default 1 MiB).
- **Low.** A run that stops inside `str`, `split` or a capability's argument copy has done up to twice its
  remaining fuel of unpaid work first (D-021): 0.13 ms for a call stopped with 400 units left.
- **Low.** String search is priced for its worst case, so ordinary searches are overcharged (the `index-of`
  adversary runs at 0.2 ns per unit).
- **Low.** Timings come from one machine that was doing other work. The worst validation program varied
  between full runs (67.0 ns per unit in the published run, 99.4 in the run at `fce2d33`, and one run under
  heavy load gave 639), so the 5.1x spread is approximate.
- **Low.** The server fix S-1 has no automated test (it needs a file locked by another process).
- **Low.** Cosmetic: in `results/run.txt` and screenshot 07 a few rows with long `review-...` names are shifted
  one column; in the playground a long run-time error line scrolls sideways in the output pane, so a screenshot
  cuts it off (`review-copies-out-of-memory.png`).

## 7. Screenshots

Every PNG listed in `docs/screenshots/README.md` was opened and looked at.

| File | Real | Note |
|---|---|---|
| 01-workbench-agent.png | yes | Matches its caption; recaptured by the review, byte-identical. |
| 02-debugger-paused.png | yes | Paused at line 10 in the third call of `fact`, frames listed; byte-identical on recapture. |
| 03-compile-error.png | yes | Error span, underline and hint; byte-identical on recapture. |
| 04-runtime-error.png | yes | Type error with stack trace; byte-identical on recapture. |
| 05-out-of-fuel-bytecode.png | yes | Stopped after 1,000,000 units, bytecode tab; byte-identical on recapture. |
| 06-results-appendix.png | yes | The builder's showed the run at 252cd6e; recaptured at 1440x1400 for the run at 8b0d1ba, complete. |
| 07-experiments-run.png | yes | Recaptured from the new `results/run.txt` with `--max-lines 110`, complete; a few long names misaligned. |
| 08-chart-speedup.png | yes | Recaptured from the new chart; labels fit. |
| 09-chart-fuel-time.png | yes | Recaptured at height 882 (more rows now); labels fit. |
| 10-chart-memory.png | yes | Recaptured at height 622 (two new rows); labels fit. |
| review-copies-out-of-memory.png | yes | New: 500 copies of a 16,384-character string stop at line 14 with `out-of-memory` after 41,294 units, 1008.8 KiB of 1.00 MiB. The same script on the reviewed commit finished with 8.0 MiB of real heap. |
| review-attacks-before.png | yes | New: live run of the attack script on the clean clone of 3a616e4. |
| review-attacks-after.png | yes | New: live run on 8b0d1ba. |

## 8. Code, architecture, security, licences, design and files

- **Code and architecture.** Matches ARCHITECTURE.md: one front end, two engines, shared built-ins and error
  messages, explicit frames, no recursion on the host stack. TypeScript in strict mode, no runtime
  dependencies, clear comments, a test that keeps literal opcode labels in step with the table. The VM's main
  loop is long by design (D-003). The tree-walker counts every allocation, garbage included, so it never had
  the copies bug; it is a baseline, not a second production engine.
- **Security.** Beyond section 5: the playground renders output with `textContent` (no `innerHTML`); the
  URL hash only selects an example; the server answers only GET and HEAD on 127.0.0.1 with a Host check and a
  strict CSP; source text refuses control and bidirectional characters. `SECURITY.md` now lists the review's
  fixes and the known gaps.
- **Performance.** Section 4. The fixes did not slow the benchmarks measurably: run side by side in one
  process (the 9 benchmark programs on both copies of the sources, alternating, 15 rounds, median of the last
  12), the fixed VM took 0.88x to 1.07x the reviewed VM's time, geometric mean 0.99x.
- **Licences.** Apache-2.0 `LICENSE`; `THIRD_PARTY_NOTICES.md` lists the two OFL-1.1 fonts (redistributed, with
  their licence texts beside them in the build) and the development-only packages with versions and licences;
  checked against `node_modules`. No other third-party code is redistributed.
- **Open-source files.** README, LICENSE, THIRD_PARTY_NOTICES, CONTRIBUTING, CODE_OF_CONDUCT, SECURITY,
  CHANGELOG, ROADMAP, issue and pull request templates, and a CI workflow (`.github/workflows/ci.yml`) that has
  never run. Present and consistent after this review's updates.
- **Design.** The "printed manual" direction is carried through: one ink blue, serif text with margin notes,
  numbered figures and listings, a dagger in the gutter for errors. Charts are readable at 2x; the SVGs ask for
  Libertinus Serif but fall back to Georgia when shown as images (documented). Long error lines scroll sideways
  (open issue above).

## 9. Release

Rebuilt from the final commit with `npm run release -- --out ../../builds/ronin-script` (the script refuses to
run with uncommitted tracked changes). `sha256sum -c SHA256SUMS.txt` passes in `builds/ronin-script/`; both
archives contain `LICENSE` and `THIRD_PARTY_NOTICES.md`, and copies sit beside them with `BUILD.txt` (commit,
date, command, tool versions). A first rebuild, from the commit before this paragraph was written, was
smoke-tested after unpacking both archives in scratch: the released library stops the copies script of
`review-copies-out-of-memory.png` with `out-of-memory` after 41,294 units and refuses a 4,097-character key with
`key-too-long`; the released `playground/server.js` served `/playground/` (200) and `app.js` (200) on
127.0.0.1:47384, answered 404 to `/..%2fpackage.json` and 421 to `Host: evil.example`. The archives were then
rebuilt from the final commit, which changed only this file.

## 10. Processes and scratch

The review started four playground servers (on ports 47383, 47380 and 47384) and stopped each by its PID;
none of its processes is left running, and nothing listens on 47380 to 47389. The `.scratch/` folder (the
clean clone, probe scripts, logs, earlier result files and the unpacked release) was deleted before the final
commit; nothing in this file depends on it.
