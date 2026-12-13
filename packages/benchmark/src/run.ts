import { execFileSync, fork } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { cpus, totalmem } from "node:os";
import { parseArgs } from "node:util";
import {
  corpusPath,
  entryId,
  getTarball,
  mapLimit,
  packageDir,
  progress,
  readCorpus,
  resultsDir,
  type CorpusEntry,
} from "./corpus.ts";
import type { Measurement } from "./worker.ts";

export type RunResult = ({ wallMs: number } & Measurement) | { error: string; wallMs: number };

export interface Results {
  label: string;
  date: string;
  corpus: { sha256: string };
  engine: { coreVersion: string; typescriptVersion: string; commit: string; dirty: boolean };
  machine: { platform: string; arch: string; cpu: string; cpuCount: number; memoryGb: number; node: string };
  runs: number;
  packages: { id: string; source: CorpusEntry["source"]; types?: string; runs: RunResult[] }[];
}

const { values: args } = parseArgs({
  options: {
    label: { type: "string" },
    runs: { type: "string", default: "3" },
    filter: { type: "string" },
  },
});
if (!args.label) {
  throw new Error("--label is required, e.g. --label ts5.6-baseline");
}
const runs = Number(args.runs);
if (!Number.isSafeInteger(runs) || runs < 1) {
  throw new Error(`--runs must be a positive integer, got ${args.runs}`);
}
// Only guards against hangs: the slowest package takes about 30 minutes on TS 5.6.
const timeoutMs = 60 * 60 * 1000;
// Packages slower than this get one run; relative noise is tiny and repeats would dominate total runtime.
const longMs = 60 * 1000;
const filter = args.filter ? new RegExp(args.filter) : undefined;

const corpus = readCorpus();
const entries = corpus.packages.filter((entry) => !filter || filter.test(entryId(entry)));

// Download and verify tarballs before timing anything, so the network never affects measurements.
const tarballs = entries.flatMap((entry) => (entry.types ? [entry, entry.types] : [entry]));
let fetched = 0;
await mapLimit(tarballs, 8, async (tarball) => {
  await getTarball(tarball);
  progress(`[fetch] ${++fetched}/${tarballs.length} ${entryId(tarball)}`, fetched, tarballs.length, 100);
});
if (process.stderr.isTTY) {
  process.stderr.write("\n");
}

const round = (ms: number) => Math.round(ms * 10) / 10;

function runOne(entry: CorpusEntry): Promise<RunResult> {
  return new Promise((resolve) => {
    const start = performance.now();
    const child = fork(new URL("worker.ts", import.meta.url), [JSON.stringify(entry)], { stdio: "inherit" });
    let measurement: Measurement | undefined;
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("message", (message) => (measurement = message as Measurement));
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      const wallMs = performance.now() - start;
      if (measurement) {
        resolve({ wallMs: round(wallMs), ...measurement });
      } else {
        const error = signal === "SIGKILL" ? `timed out after ${timeoutMs / 1000}s` : `exited with ${signal ?? code}`;
        resolve({ error, wallMs: round(wallMs) });
      }
    });
  });
}

const results: Results["packages"] = entries.map((entry) => ({
  id: entryId(entry),
  source: entry.source,
  ...(entry.types && { types: entryId(entry.types) }),
  runs: [],
}));

// Interleave runs across packages so thermal throttling or background load affects all packages evenly.
for (let run = 1; run <= runs; run++) {
  for (const [index, entry] of entries.entries()) {
    // Stop repeating a package once any of its runs fails or is slow.
    if (results[index].runs.some((result) => "error" in result || result.wallMs > longMs)) {
      continue;
    }
    progress(`[run ${run}/${runs}] ${index + 1}/${entries.length} ${entryId(entry)}`, index + 1, entries.length);
    const result = await runOne(entry);
    if ("error" in result) {
      process.stderr.write(`\n  ${entryId(entry)}: ${result.error}\n`);
    }
    results[index].runs.push(result);
  }
}
if (process.stderr.isTTY) {
  process.stderr.write("\n");
}

const git = (...gitArgs: string[]) => execFileSync("git", gitArgs, { cwd: packageDir, encoding: "utf8" }).trim();
// Resolve from core so we record the exact TypeScript version it loads.
const requireFromCore = createRequire(import.meta.resolve("@arethetypeswrong/core"));
const output: Results = {
  label: args.label,
  date: new Date().toISOString(),
  corpus: {
    sha256: createHash("sha256").update(readFileSync(corpusPath)).digest("hex"),
  },
  engine: {
    coreVersion: requireFromCore("../package.json").version,
    typescriptVersion: requireFromCore("typescript/package.json").version,
    commit: git("rev-parse", "HEAD"),
    dirty: git("status", "--porcelain", "--", "../core/src").length > 0,
  },
  machine: {
    platform: process.platform,
    arch: process.arch,
    cpu: cpus()[0]?.model ?? "unknown",
    cpuCount: cpus().length,
    memoryGb: Math.round(totalmem() / 2 ** 30),
    node: process.version,
  },
  runs,
  packages: results,
};
mkdirSync(resultsDir, { recursive: true });
const outPath = `${resultsDir}${args.label}.json`;
writeFileSync(outPath, JSON.stringify(output, null, 2) + "\n");
process.stderr.write(`Wrote ${outPath}\n`);
