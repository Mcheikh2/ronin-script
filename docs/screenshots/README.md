# Screenshots

Every image here is a real capture of this repository's code, taken on 2026-12-25 on the machine
described in [docs/RESULTS.md](../RESULTS.md). The playground captures use the mock grid world from
`examples/world.ts` (test data made by the example, not a real game). Commands are run from the project
folder, with `RONIN_ROOT` set to the studio root that holds `tools/` (the capture tools are not part of
this repository).

The playground captures need the server running first: `npm start` (it builds `dist/` and serves it on
`http://127.0.0.1:47380`).

| File | What it shows |
|---|---|
| `01-workbench-agent.png` | The workbench after running "An agent's turn": the listing, the output, the fuel and memory meters and the grid world (Fig. 3.1). |
| `02-debugger-paused.png` | "Breakpoints and steps" paused at the breakpoint on line 10 in the third nested call of `fact` (Run, then Continue twice), with the Frames tab open: every frame with its locals, then the globals. |
| `03-compile-error.png` | "A typo": the compile error with its source span, the wavy underline in the listing, the dagger in the gutter and the "did you mean `health`?" hint. Nothing ran. |
| `04-runtime-error.png` | "An error deep in a call": a runtime type error with its span and the stack trace through `label`, `roster` and the top level. |
| `05-out-of-fuel-bytecode.png` | "A runaway loop" stopped after its 1,000,000 units of fuel, with the Bytecode tab open: the disassembly, with the instructions of line 5, where it stopped, marked. |
| `06-results-appendix.png` | The playground's appendix "A Measured results", which shows the charts made by `npm run experiments` (the run at commit 8b0d1ba). |
| `07-experiments-run.png` | Terminal capture of the published experiment run (`results/run.txt`, the log of `npm run experiments` at commit 8b0d1ba). In the fuel-time block a few rows with long `review-...` names are pushed one column to the right; the numbers are the same as in `results/results.json`. |
| `08-chart-speedup.png` | Chart: bytecode VM against the tree-walking interpreter, from `docs/charts/speedup.svg`. |
| `09-chart-fuel-time.png` | Chart: nanoseconds per fuel unit, flat against weighted cost models, from `docs/charts/fuel-time.svg`. |
| `10-chart-memory.png` | Chart: the memory model's bytes per value against V8's heap, from `docs/charts/memory.svg`. |
| `review-copies-out-of-memory.png` | Added by the independent review (see [VERIFICATION.md](../../VERIFICATION.md)). A script typed into the workbench over the first example (so the listing is still called `hello.ronin`) keeps 500 separate copies of one 16,384-character string. Before the review equal strings counted once: on the reviewed commit the same script, run from Node with the same 1 MiB limit, finished with all 500 copies and 8.0 MiB of real heap growth. Now each copy counts and it stops with `out-of-memory` at line 14 after 41,294 units. |
| `review-attacks-before.png` | Added by the review. Terminal capture of `experiments/micro/review-attacks.ts` run against the reviewed commit 3a616e4 (a clean clone in the git-ignored `.scratch/` folder): time per unit of fuel of each attack the review found, and real heap growth of the memory attacks. |
| `review-attacks-after.png` | Added by the review. The same script run against the fixed source (commit 8b0d1ba). |

## Commands

Captures 01 to 05 come from one scripted browser session ([steps.json](steps.json)). The review ran it again at commit 8b0d1ba;
the five files came out byte-identical to the committed ones, so they were not changed:

```sh
node "$RONIN_ROOT/tools/shot-web.mjs" --url "http://127.0.0.1:47380/playground/#agent" --steps docs/screenshots/steps.json --width 1440 --height 900
```

Capture 06 ([steps-appendix.json](steps-appendix.json)):

```sh
node "$RONIN_ROOT/tools/shot-web.mjs" --url "http://127.0.0.1:47380/playground/#hello" --steps docs/screenshots/steps-appendix.json --width 1440 --height 1400
```

Capture 07 renders the saved log of the experiment run (the run itself is `npm run experiments`, about
80 seconds on the machine above):

```sh
node "$RONIN_ROOT/tools/termshot.mjs" --out docs/screenshots/07-experiments-run.png --input results/run.txt --label "npm run experiments" --exit-code 0 --title "Ronin Script: npm run experiments (results/run.txt)" --max-lines 110 --width 1100
```

Captures 08 to 10 render the chart SVGs written by `npm run experiments`:

```sh
node "$RONIN_ROOT/tools/shot-web.mjs" --file docs/charts/speedup.svg --out docs/screenshots/08-chart-speedup.png --width 760 --height 448 --scale 2
node "$RONIN_ROOT/tools/shot-web.mjs" --file docs/charts/fuel-time.svg --out docs/screenshots/09-chart-fuel-time.png --width 760 --height 882 --scale 2
node "$RONIN_ROOT/tools/shot-web.mjs" --file docs/charts/memory.svg --out docs/screenshots/10-chart-memory.png --width 760 --height 622 --scale 2
```

The review's workbench capture ([steps-review.json](steps-review.json) types the script into the editor and runs it):

```sh
node "$RONIN_ROOT/tools/shot-web.mjs" --url "http://127.0.0.1:47380/playground/#hello" --steps docs/screenshots/steps-review.json --width 1440 --height 900
```

The review's two terminal captures run the attack script live. The first needs a clean copy of the reviewed
commit in `.scratch/clone` (`git clone . .scratch/clone` then `git -C .scratch/clone checkout 3a616e4`; the
script takes the path of that copy's `src/index.ts` relative to itself):

```sh
node "$RONIN_ROOT/tools/termshot.mjs" --out docs/screenshots/review-attacks-before.png --cwd . --title "Review attacks on the reviewed commit 3a616e4 (a clean clone in a scratch folder)" --width 1100 -- node --expose-gc experiments/micro/review-attacks.ts ../../.scratch/clone/src/index.ts
node "$RONIN_ROOT/tools/termshot.mjs" --out docs/screenshots/review-attacks-after.png --cwd . --title "Review attacks on the fixed source (commit 8b0d1ba)" --width 1100 -- node --expose-gc experiments/micro/review-attacks.ts
```

Times in these two captures vary from run to run by tens of percent on a machine that is doing other work;
the ratios between before and after are what they show.

Every browser capture reported "no console errors".

## Fonts in the charts

The chart SVGs name Libertinus Serif first. An SVG shown as an image cannot load web fonts, so in these
PNGs and in the playground's appendix the charts fall back to a system serif (Georgia on Windows).
