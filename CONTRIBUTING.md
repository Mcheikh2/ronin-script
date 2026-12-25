# Contributing to Ronin Script

Thank you for helping. This is a small experimental project; the bar for a change is that it keeps the
guarantees (fuel, memory, capabilities, determinism) provable by a test, and that any number it quotes was
measured.

## Set up

```sh
npm ci
npm test            # 236 tests, a few seconds
npm run typecheck
```

Node.js 22.18 or newer runs the TypeScript sources directly; there is no build step for development.
`npm start` builds `dist/` and serves the playground on http://127.0.0.1:47380.

## Before you open a pull request

1. **Tests.** Add or change a test for every behaviour you add or fix. Language rules go in
   `tests/semantics.test.ts`, which runs each case on both engines; a new built-in or opcode also needs a
   fuel-exactness check (see `tests/limits.test.ts`).
2. **Both engines agree.** The tree-walker (`src/treewalk.ts`) must accept the same programs and produce the
   same results as the VM. `tests/differential.test.ts` will tell you if they do not.
3. **Cost before work.** An instruction or built-in must know its whole fuel cost before it changes
   anything. If its work grows with the data, charge for it in the weighted model (`src/costs.ts`) and
   compute the charge from the arguments first.
4. **No host recursion on script data.** Anything that walks script values must be iterative or bounded by
   a limit the parser or the VM enforces.
5. **Determinism.** No `Date`, no `Math.random`, no `Math.sin` and friends, no iteration over unordered
   host structures inside the VM.
6. **Opcodes.** The dispatch `switch` uses number literals with a comment (`case 7: // ADD`);
   `tests/opcodes.test.ts` checks them against `src/opcodes.ts`.
7. **Numbers in docs.** `docs/RESULTS.md` is written by `npm run experiments`; do not edit it by hand. A
   change that affects speed, fuel or memory should re-run the experiments and commit the new results with
   the machine they ran on.

## Style

TypeScript in strict mode, erasable syntax only (no `enum`, no parameter properties, no namespaces) so
that Node can run the files directly. Imports name `.ts` files. Keep comments about *why*, and keep error
messages in plain words with a hint where a fix is likely.

## Commits and pull requests

One topic per pull request. Describe what changed, how you tested it, and any measured effect. The pull
request template lists the checks.

## Reporting problems

Bugs and ideas: open an issue with the templates in `.github/ISSUE_TEMPLATE/`. A way for a script to escape
its fuel, memory or capabilities is a security problem: follow [SECURITY.md](SECURITY.md) instead of
opening a public issue.

By contributing you agree that your contribution is licensed under the Apache License 2.0, and you agree to
follow the [Code of Conduct](CODE_OF_CONDUCT.md).
