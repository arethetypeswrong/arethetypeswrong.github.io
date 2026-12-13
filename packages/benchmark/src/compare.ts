import { readFileSync } from "node:fs";
import type { Results, RunResult } from "./run.ts";
import type { Measurement } from "./worker.ts";

type Run = Exclude<RunResult, { error: string }>;
type Metric = { name: string; unit: "ms" | "MB"; get: (run: Run) => number };

const metrics: Metric[] = [
  { name: "Wall time", unit: "ms", get: (run) => run.wallMs },
  { name: "checkPackage", unit: "ms", get: (run) => run.checkMs },
  { name: "Peak RSS", unit: "MB", get: (run) => run.maxRssKb / 1024 },
];

const buckets: { name: string; test: (size: Measurement["size"]) => boolean }[] = [
  { name: "Small (≤ 20 type files)", test: (size) => size.typeFiles <= 20 },
  { name: "Medium (21–200)", test: (size) => size.typeFiles > 20 && size.typeFiles <= 200 },
  { name: "Large (> 200)", test: (size) => size.typeFiles > 200 },
];

interface PackageSummary {
  id: string;
  size: Measurement["size"];
  /** Parallel to `metrics`. */
  medians: number[];
}

function summarize(results: Results): { packages: Map<string, PackageSummary>; failed: string[] } {
  const packages = new Map<string, PackageSummary>();
  const failed: string[] = [];
  for (const pkg of results.packages) {
    // Include the @types companion so packages only match when both runs checked the same inputs.
    const id = pkg.types ? `${pkg.id} + ${pkg.types}` : pkg.id;
    const runs = pkg.runs.filter((run): run is Run => !("error" in run));
    if (runs.length < pkg.runs.length) {
      const errors = new Set(pkg.runs.flatMap((run) => ("error" in run ? [run.error] : [])));
      failed.push(`${id}: ${[...errors].join("; ")}`);
    }
    if (runs.length) {
      packages.set(id, { id, size: runs[0].size, medians: metrics.map((m) => median(runs.map(m.get))) });
    }
  }
  return { packages, failed };
}

function median(values: number[]): number {
  return quantile(values, 0.5);
}

function quantile(values: number[], q: number): number {
  const sorted = values.slice().sort((a, b) => a - b);
  const position = (sorted.length - 1) * q;
  const lower = Math.floor(position);
  return sorted[lower] + (sorted[Math.min(lower + 1, sorted.length - 1)] - sorted[lower]) * (position - lower);
}

function geometricMean(values: number[]): number {
  return Math.exp(values.reduce((sum, v) => sum + Math.log(v), 0) / values.length);
}

const format = (value: number, unit: string) =>
  unit === "ms" && value >= 10_000
    ? `${(value / 1000).toFixed(1)} s`
    : `${value.toFixed(unit === "MB" ? 0 : 1)} ${unit}`;
const formatRatio = (ratio: number) => `${ratio.toFixed(2)}×`;

function describe(results: Results): string {
  const { engine, machine, corpus } = results;
  return (
    `${results.label}: core ${engine.coreVersion}, TypeScript ${engine.typescriptVersion}, ` +
    `${engine.commit.slice(0, 7)}${engine.dirty ? " (dirty)" : ""}, ${results.runs} runs, ` +
    `${machine.cpu} × ${machine.cpuCount}, Node ${machine.node}, corpus ${corpus.sha256.slice(0, 7)}`
  );
}

function table(header: string[], rows: string[][]): string {
  return [header, header.map(() => "---"), ...rows].map((row) => `| ${row.join(" | ")} |`).join("\n");
}

function single(results: Results) {
  const { packages, failed } = summarize(results);
  const lines = [`# ${results.label}`, "", describe(results), ""];
  for (const metric of metrics) {
    const index = metrics.indexOf(metric);
    lines.push(`## ${metric.name}`, "");
    const rows = buckets.map((bucket) => {
      const values = [...packages.values()].filter((p) => bucket.test(p.size)).map((p) => p.medians[index]);
      if (!values.length) {
        return [bucket.name, "0", "", "", "", ""];
      }
      return [
        bucket.name,
        String(values.length),
        format(median(values), metric.unit),
        format(quantile(values, 0.9), metric.unit),
        format(Math.max(...values), metric.unit),
        metric.unit === "ms"
          ? format(
              values.reduce((a, b) => a + b, 0),
              metric.unit,
            )
          : "",
      ];
    });
    lines.push(table(["Bucket", "Packages", "Median", "p90", "Max", "Total"], rows), "");
  }
  const slowest = [...packages.values()].sort((a, b) => b.medians[0] - a.medians[0]).slice(0, 10);
  lines.push("## Slowest", "");
  lines.push(
    table(
      ["Package", "Type files", "Entrypoints", "Wall time", "Peak RSS"],
      slowest.map((p) => [
        p.id,
        String(p.size.typeFiles),
        String(p.size.entrypoints),
        format(p.medians[0], "ms"),
        format(p.medians[2], "MB"),
      ]),
    ),
    "",
  );
  lines.push(...failures(failed));
  console.log(lines.join("\n"));
}

function compare(before: Results, after: Results) {
  if (before.corpus.sha256 !== after.corpus.sha256) {
    console.warn("Warning: the two results used different corpora. Only packages in both are compared.\n");
  }
  const a = summarize(before);
  const b = summarize(after);
  const both = [...a.packages.values()].filter((p) => b.packages.has(p.id));
  const lines = [
    `# ${before.label} → ${after.label}`,
    "",
    `- Before: ${describe(before)}`,
    `- After: ${describe(after)}`,
    "",
    "Ratios are after ÷ before for each package, so below 1× is faster. Buckets use the before sizes.",
    "",
  ];
  for (const [index, metric] of metrics.entries()) {
    lines.push(`## ${metric.name}`, "");
    const rows = [...buckets, { name: "All", test: () => true }].map((bucket) => {
      const packages = both.filter((p) => bucket.test(p.size));
      if (!packages.length) {
        return [bucket.name, "0", "", "", "", "", ""];
      }
      const ratios = packages.map((p) => b.packages.get(p.id)!.medians[index] / p.medians[index]);
      const total = (summaries: number[]) => summaries.reduce((sum, v) => sum + v, 0);
      return [
        bucket.name,
        String(packages.length),
        format(median(packages.map((p) => p.medians[index])), metric.unit),
        format(median(packages.map((p) => b.packages.get(p.id)!.medians[index])), metric.unit),
        formatRatio(geometricMean(ratios)),
        formatRatio(quantile(ratios, 0.9)),
        metric.unit === "ms"
          ? formatRatio(
              total(packages.map((p) => b.packages.get(p.id)!.medians[index])) /
                total(packages.map((p) => p.medians[index])),
            )
          : "",
      ];
    });
    lines.push(
      table(["Bucket", "Packages", "Median before", "Median after", "Geomean ratio", "p90 ratio", "Total ratio"], rows),
      "",
    );
  }
  const byRatio = both
    .map((p) => ({ id: p.id, ratio: b.packages.get(p.id)!.medians[0] / p.medians[0], before: p.medians[0] }))
    .sort((x, y) => y.ratio - x.ratio);
  const row = (p: (typeof byRatio)[number]) => [
    p.id,
    format(p.before, "ms"),
    format(b.packages.get(p.id)!.medians[0], "ms"),
    formatRatio(p.ratio),
  ];
  const header = ["Package", "Before", "After", "Ratio"];
  const ratioTable = (packages: typeof byRatio) => (packages.length ? table(header, packages.map(row)) : "None.");
  const slowdowns = byRatio.filter((p) => p.ratio > 1).slice(0, 10);
  const speedups = byRatio
    .filter((p) => p.ratio < 1)
    .slice(-10)
    .reverse();
  lines.push("## Biggest slowdowns (wall time)", "", ratioTable(slowdowns), "");
  lines.push("## Biggest speedups (wall time)", "", ratioTable(speedups), "");
  // A cheap correctness check: the same package should report the same number of problems on any engine.
  const problemChanges = both
    .map((p) => ({ id: p.id, before: p.size.problems, after: b.packages.get(p.id)!.size.problems }))
    .filter((p) => p.before !== p.after);
  lines.push(
    "## Problem count differences",
    "",
    problemChanges.length
      ? table(
          ["Package", "Before", "After"],
          problemChanges.map((p) => [p.id, String(p.before), String(p.after)]),
        )
      : "None.",
    "",
  );
  lines.push(...failures(a.failed, "Failed before"), ...failures(b.failed, "Failed after"));
  console.log(lines.join("\n"));
}

function failures(failed: string[], title = "Failed"): string[] {
  return failed.length ? [`## ${title}`, "", ...failed.map((f) => `- ${f}`), ""] : [];
}

const [beforePath, afterPath] = process.argv.slice(2);
if (!beforePath) {
  throw new Error("Usage: node src/compare.ts <results.json> [<after.json>]");
}
const read = (path: string): Results => JSON.parse(readFileSync(path, "utf8"));
if (afterPath) {
  compare(read(beforePath), read(afterPath));
} else {
  single(read(beforePath));
}
