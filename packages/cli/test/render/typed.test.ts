import assert from "node:assert";
import { test } from "node:test";
import type {
  Analysis,
  EntrypointResolutionAnalysis,
  InternalResolutionErrorProblem,
  ResolutionKind,
} from "@arethetypeswrong/core";
import { typed } from "@arethetypeswrong/cli/internal/render";

const trace = [
  "Resolving in ESM mode with conditions 'import', 'types', 'node'.",
  "======== Module name './missing' was not resolved. ========",
];

const problem: InternalResolutionErrorProblem = {
  kind: "InternalResolutionError",
  resolutionOption: "node16",
  resolutionMode: 99 as InternalResolutionErrorProblem["resolutionMode"],
  fileName: "/node_modules/fixture/index.d.mts",
  moduleSpecifier: "./missing",
  pos: 0,
  end: 11,
  trace,
};

interface AnalysisOptions {
  problems?: Analysis["problems"];
  entrypoints?: string[];
  /** Resolution kinds in which each problem is visible, for every entrypoint */
  visibleIn?: ResolutionKind[] | ((problem: Analysis["problems"][number]) => ResolutionKind[]);
}

function analysis({
  problems = [problem],
  entrypoints = ["."],
  visibleIn = ["node16-esm"],
}: AnalysisOptions = {}): Analysis {
  const resolution = (resolutionKind: ResolutionKind): EntrypointResolutionAnalysis => ({
    name: "fixture",
    resolutionKind,
    visibleProblems: problems.flatMap((problem, i) =>
      (typeof visibleIn === "function" ? visibleIn(problem) : visibleIn).includes(resolutionKind) ? [i] : [],
    ),
  });
  return {
    packageName: "fixture",
    packageVersion: "1.0.0",
    buildTools: {},
    types: { kind: "included" },
    entrypoints: Object.fromEntries(
      entrypoints.map((subpath) => [
        subpath,
        {
          subpath,
          hasTypes: true,
          isWildcard: false,
          resolutions: {
            node10: resolution("node10"),
            "node16-cjs": resolution("node16-cjs"),
            "node16-esm": resolution("node16-esm"),
            bundler: resolution("bundler"),
          },
        },
      ]),
    ),
    programInfo: {
      node10: {},
      node16: { moduleKinds: {} },
      bundler: {},
    },
    problems,
  };
}

const options = { emoji: false, format: "ascii" } as const;

function count(output: string, text: string) {
  return output.split(text).length - 1;
}

test("summary names each unresolved import and where it is", async () => {
  const output = await typed(analysis(), options);
  assert.match(
    output,
    /\n {2}'\.\/missing' failed to resolve using node16-esm from '\/node_modules\/fixture\/index\.d\.mts'\n/,
  );
  assert.doesNotMatch(output, /Use -f json|Use `-f json`/);
  assert.doesNotMatch(output, /Internal resolution trace/);
});

test("summary lists every resolution kind a problem is visible in", async () => {
  const output = await typed(analysis({ visibleIn: ["node16-cjs", "node16-esm"] }), options);
  assert.match(output, /'\.\/missing' failed to resolve using node16-cjs, node16-esm from/);
});

test("summary mentions a problem once when several entrypoints share it", async () => {
  const output = await typed(analysis({ entrypoints: [".", "./sub"] }), options);
  assert.strictEqual(count(output, "'./missing' failed to resolve"), 1);
  // ...but the table shows it for each entrypoint
  assert.strictEqual(count(output, "Internal resolution error: './missing'"), 2);
});

test("summary merges an import's problems from different resolution options", async () => {
  const bundlerProblem: InternalResolutionErrorProblem = { ...problem, resolutionOption: "bundler" };
  const visibleIn = (p: Analysis["problems"][number]): ResolutionKind[] =>
    p === bundlerProblem ? ["bundler"] : ["node16-cjs", "node16-esm"];
  const output = await typed(analysis({ problems: [problem, bundlerProblem], visibleIn }), options);
  assert.strictEqual(count(output, "'./missing' failed to resolve"), 1);
  assert.match(output, /'\.\/missing' failed to resolve using node16-cjs, node16-esm, bundler from/);

  // Not ignored, because the bundler problem is in a required resolution
  const partlyIgnored = await typed(analysis({ problems: [problem, bundlerProblem], visibleIn }), {
    ...options,
    ignoreResolutions: ["node16-cjs", "node16-esm"],
  });
  assert.match(partlyIgnored, /'\.\/missing' failed to resolve using bundler from/);
});

test("summary omits problems only visible in ignored resolutions but the table keeps them", async () => {
  const ignored = await typed(analysis(), { ...options, ignoreResolutions: ["node16-esm"] });
  assert.match(ignored, /No problems found/);
  assert.doesNotMatch(ignored, /failed to resolve|InternalResolutionError\.md/);
  assert.match(ignored, /\(ignored\) Internal resolution error: '\.\/missing'/);
});

test("summary keeps a shared failure but omits an ignored import of the same kind", async () => {
  const ignored = { ...problem, moduleSpecifier: "./ignored" };
  const visibleIn = (p: Analysis["problems"][number]): ResolutionKind[] =>
    p === ignored ? ["node16-cjs"] : ["node16-cjs", "node16-esm"];
  const output = await typed(analysis({ problems: [problem, ignored], visibleIn }), {
    ...options,
    ignoreResolutions: ["node16-cjs"],
  });
  assert.match(output, /'\.\/missing' failed to resolve using node16-esm from/);
  assert.doesNotMatch(output, /'\.\/ignored' failed to resolve/);
});

test("table cells name each unresolved specifier once", async () => {
  const otherFile = { ...problem, fileName: "/node_modules/fixture/other.d.mts" };
  const otherSpecifier = { ...problem, moduleSpecifier: "./gone" };
  const output = await typed(analysis({ problems: [problem, otherFile, otherSpecifier] }), {
    ...options,
    summary: false,
  });
  assert.strictEqual(count(output, "Internal resolution error: './missing'"), 1);
  assert.strictEqual(count(output, "Internal resolution error: './gone'"), 1);
  assert.doesNotMatch(output, /failed to resolve/);
});

test("--verbose prints each trace once", async () => {
  const output = await typed(analysis({ entrypoints: [".", "./sub"] }), { ...options, verbose: true });
  for (const line of trace) {
    assert.strictEqual(count(output, line), 1);
  }
});

test("--verbose prints no traces without internal resolution errors", async () => {
  const output = await typed(analysis({ problems: [] }), { ...options, verbose: true });
  assert.doesNotMatch(output, /Internal resolution trace/);
});
