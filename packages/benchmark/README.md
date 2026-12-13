# @arethetypeswrong/benchmark

Benchmark harness for `@arethetypeswrong/core`'s `checkPackage` against a pinned corpus of npm packages.

## Usage

```sh
pnpm tsgo                                                        # from repo root, builds core/dist
cd packages/benchmark
node src/run.ts --label <name>                                   # writes results/<name>.json
node src/compare.ts results/<before>.json [results/<after>.json]
```

`run.ts` options:

- `--runs <n>`: runs per package, interleaved across the corpus (default `3`). A package stops repeating once any of its runs fails or takes over a minute.
- `--filter <regex>`: only run packages whose `name@version` matches.

`run.ts` first downloads any tarballs missing from `.cache` and verifies every tarball's digest, before timing anything. A full run on TS 5.6 takes over an hour, dominated by `date-fns` (~30m) and `drizzle-orm` (~25m). Passing one file to `compare.ts` prints a summary instead of a comparison.

## Corpus

[`corpus.json`](corpus.json) is a fixed list of 217 packages, each pinned (with its `@types` companion when it ships no types) to an exact version and SHA-512 digest. It was selected once, in December 2026:

- **Sampled** (150 packages): a random sample of [npm-high-impact](https://github.com/wooorm/npm-high-impact), skipping packages with no types of their own or on DefinitelyTyped.
- **Large** (67 packages): hand-picked large or high-entrypoint packages, so the corpus always includes slow checks.

The selection code isn't kept. Result files record the corpus SHA-256 and are only comparable across identical corpora, so changing the corpus means recording a new baseline.

## Measurements

Each run forks a fresh Node process per package:

| Field       | Description                                           |
| ----------- | ----------------------------------------------------- |
| `wallMs`    | Worker process start to exit                          |
| `importMs`  | Importing `@arethetypeswrong/core` (and `typescript`) |
| `extractMs` | Unpacking cached tarballs into memory                 |
| `checkMs`   | `checkPackage`                                        |
| `maxRssKb`  | Peak RSS of the worker process                        |
| `size`      | Counts of TypeScript files, entrypoints, and problems |

Comparing two results also lists packages whose problem count changed, as a cheap check that a new engine reports the same problems.

To see where time goes inside `checkPackage`, profile a single package (for example with `node --cpu-prof`) rather than adding instrumentation to core.

Note for out-of-process engines (e.g., TypeScript 7): `maxRssKb` only covers the Node worker process, so peak memory of any external server process will need to be added separately.
