import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const packageDir = fileURLToPath(new URL("../", import.meta.url));
export const corpusPath = fileURLToPath(new URL("../corpus.json", import.meta.url));
export const resultsDir = fileURLToPath(new URL("../results/", import.meta.url));
const cacheDir = fileURLToPath(new URL("../.cache/tarballs/", import.meta.url));

export interface Tarball {
  name: string;
  version: string;
  tarball: string;
  integrity: string;
}

export interface CorpusEntry extends Tarball {
  types?: Tarball;
  /** Randomly `"sampled"` from npm-high-impact, or a hand-picked `"large"` package. */
  source: "sampled" | "large";
}

export interface Corpus {
  packages: CorpusEntry[];
}

export function readCorpus(): Corpus {
  return JSON.parse(readFileSync(corpusPath, "utf8"));
}

export function entryId(entry: Tarball): string {
  return `${entry.name}@${entry.version}`;
}

export function cachePath(entry: Pick<Tarball, "name" | "version">): string {
  return `${cacheDir}${entry.name.replace("/", "__")}-${entry.version}.tgz`;
}

function sha512(data: Uint8Array): string {
  return `sha512-${createHash("sha512").update(data).digest("base64")}`;
}

export async function getTarball(entry: Tarball): Promise<Uint8Array> {
  const path = cachePath(entry);
  if (existsSync(path)) {
    const data = new Uint8Array(readFileSync(path));
    if (sha512(data) === entry.integrity) {
      return data;
    }
  }
  const data = await download(entry.tarball);
  if (sha512(data) !== entry.integrity) {
    throw new Error(`Integrity mismatch for ${entryId(entry)} from ${entry.tarball}`);
  }
  writeCached(entry, data);
  return data;
}

async function download(url: string): Promise<Uint8Array> {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`${response.status} ${response.statusText} from ${url}`);
      }
      return new Uint8Array(await response.arrayBuffer());
    } catch (error) {
      if (attempt === 3) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
    }
  }
}

function writeCached(entry: Pick<Tarball, "name" | "version">, data: Uint8Array) {
  mkdirSync(cacheDir, { recursive: true });
  const path = cachePath(entry);
  writeFileSync(`${path}.tmp`, data);
  renameSync(`${path}.tmp`, path);
}

export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await fn(items[index]);
      }
    }),
  );
  return results;
}

export function progress(line: string, count: number, total: number, every = 25) {
  if (process.stderr.isTTY) {
    process.stderr.write(`\r${line}`.padEnd(100));
  } else if (count === total || count % every === 0) {
    process.stderr.write(`${line}\n`);
  }
}
