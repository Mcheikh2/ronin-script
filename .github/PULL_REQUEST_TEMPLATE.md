## What changes

## Why

## How it was tested

- [ ] `npm test` passes
- [ ] `npm run typecheck` passes
- [ ] New or changed behaviour has a test (language rules run on both engines in `tests/semantics.test.ts`)
- [ ] New work that grows with the data is charged in the weighted cost model, computed before the work
- [ ] Fuel exactness still holds (`tests/limits.test.ts`; `node experiments/run-all.ts --quick` for a wider check)
- [ ] No new source of non-determinism (clock, host randomness, unordered iteration, unspecified math)
- [ ] Docs updated (README, docs/LANGUAGE.md, CHANGELOG.md)

## Measured effect

If this changes speed, fuel or memory behaviour: the numbers before and after, the command, and the
machine. `docs/RESULTS.md` is only ever written by `npm run experiments`.
