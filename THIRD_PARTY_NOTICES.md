# Third-party notices

Ronin Script is licensed under the Apache License 2.0 (see `LICENSE`). This file lists every third-party
component the repository uses or redistributes. Licences were read from each package's `package.json` and
licence file in `node_modules` (versions pinned in `package-lock.json`) on 2026-12-25.

## Redistributed (inside the playground build and the release archives)

### Inconsolata (font)

- Files: `inconsolata-400.woff2` and `inconsolata-700.woff2` (latin subset), from the npm package
  `@fontsource/inconsolata` 6.0.0 (https://github.com/fontsource/font-files).
- Copyright 2006 The Inconsolata Project Authors.
- Licence: SIL Open Font License, Version 1.1 (`OFL-1.1`). The full text ships beside the fonts as
  `playground/fonts/LICENSE-Inconsolata.txt` in the build, copied from the package's `LICENSE` file.
- Used for code in the playground.

### Libertinus Serif (font)

- Files: `libertinus-serif-400.woff2`, `libertinus-serif-400-italic.woff2` and `libertinus-serif-600.woff2`
  (latin subset), from the npm package `@fontsource/libertinus-serif` 6.0.0
  (https://github.com/fontsource/font-files).
- Copyright 2025 The Libertinus Serif Project Authors (https://github.com/googlefonts/libertinus), and the
  other Libertinus project authors named in the licence file.
- Licence: SIL Open Font License, Version 1.1 (`OFL-1.1`). The full text ships beside the fonts as
  `playground/fonts/LICENSE-Libertinus-Serif.txt` in the build, copied from the package's `LICENSE` file.
- Used for text in the playground.

The fonts are served from the build; the playground loads nothing from other origins.

## Development only (not redistributed)

These are `devDependencies`. They are needed to type-check, test and build, and none of their code is copied
into the library build or the playground: the TypeScript compiler emits only this project's code (no helper
library is inlined for the ES2023 target).

| Package | Version | Licence | Source |
|---|---|---|---|
| `typescript` | 7.1.2 | Apache-2.0 | https://github.com/microsoft/TypeScript |
| `@typescript/typescript-<platform>` (the native compiler binary for the installing machine, an optional dependency of `typescript`; `typescript-win32-x64` here) | 7.1.2 | Apache-2.0 | https://github.com/microsoft/TypeScript |
| `@types/node` | 24.19.5 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped |
| `undici-types` (dependency of `@types/node`) | 7.24.6 | MIT | https://github.com/nodejs/undici |
| `@fontsource/inconsolata` | 6.0.0 | OFL-1.1 | https://github.com/fontsource/font-files |
| `@fontsource/libertinus-serif` | 6.0.0 | OFL-1.1 | https://github.com/fontsource/font-files |

## Text

- `CODE_OF_CONDUCT.md` is the Contributor Covenant, version 2.1
  (https://www.contributor-covenant.org/version/2/1/code_of_conduct.html), licensed under CC BY 4.0, with
  the enforcement contact filled in.
- `LICENSE` is the Apache License, Version 2.0 (https://www.apache.org/licenses/LICENSE-2.0).

## Not part of this repository

The screenshots in `docs/screenshots/` were captured with tools of the RONIN Labs studio
(`tools/shot-web.mjs`, which drives the locally installed Google Chrome through `playwright-core`, and
`tools/termshot.mjs`). Those tools are not included or redistributed here. The algorithms implemented from
published descriptions (xoshiro128\*\* and splitmix32, Pratt parsing) are cited in `README.md`; no code was
copied from their reference implementations.

## Original work

The language, compiler, VM, tests, experiments, playground, example scripts, the mock grid world, the
favicon and the charts are original to this project and covered by `LICENSE`.
