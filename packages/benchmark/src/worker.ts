import { readFileSync } from "node:fs";
import { cachePath, type CorpusEntry } from "./corpus.ts";

export interface Measurement {
  importMs: number;
  extractMs: number;
  checkMs: number;
  maxRssKb: number;
  size: {
    typeFiles: number;
    entrypoints: number;
    problems: number;
  };
}

const round = (ms: number) => Math.round(ms * 10) / 10;

const entry: CorpusEntry = JSON.parse(process.argv[2]);
const readTarball = (tarball: { name: string; version: string }) => new Uint8Array(readFileSync(cachePath(tarball)));
const data = readTarball(entry);
const typesData = entry.types && readTarball(entry.types);

let start = performance.now();
const { checkPackage, createPackageFromTarballData } = await import("@arethetypeswrong/core");
const importMs = performance.now() - start;

start = performance.now();
let pkg = createPackageFromTarballData(data);
if (typesData) {
  pkg = pkg.mergedWithTypes(createPackageFromTarballData(typesData));
}
const extractMs = performance.now() - start;

start = performance.now();
const result = await checkPackage(pkg);
const checkMs = performance.now() - start;

const measurement: Measurement = {
  importMs: round(importMs),
  extractMs: round(extractMs),
  checkMs: round(checkMs),
  maxRssKb: process.resourceUsage().maxRSS,
  size: {
    typeFiles: pkg.listFiles().filter((file) => /\.d\.[cm]?ts$|\.[cm]?tsx?$/.test(file)).length,
    entrypoints: result.types ? Object.keys(result.entrypoints).length : 0,
    problems: result.types ? result.problems.length : 0,
  },
};
process.send!(measurement, () => process.disconnect!());
