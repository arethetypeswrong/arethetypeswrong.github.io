import { execFileSync, type SpawnSyncReturns } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import assert from "node:assert";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Command, Option } from "commander";

const directoryPath = path.dirname(fileURLToPath(import.meta.url));
const attw = path.resolve(directoryPath, "../../dist/index.js");
const ajv = path.resolve(directoryPath, "../../../core/test/fixtures/ajv@8.12.0.tgz");

// The options from src/index.ts that these tests touch.
function createProgram() {
  return new Command()
    .exitOverride()
    .configureOutput({ writeErr: () => {} })
    .addOption(new Option("--definitely-typed [version]").default(true))
    .option("--no-definitely-typed")
    .addOption(new Option("-f, --format <format>").choices(["auto", "json", "table-flipped"]).default("auto"))
    .option("-q, --quiet")
    .addOption(new Option("--ignore-rules <rules...>").default([]))
    .addOption(new Option("--profile <profile>").default("strict"))
    .option("--summary", "", true)
    .option("--no-summary")
    .option("--emoji", "", true)
    .option("--no-emoji")
    .option("--config-path <path>");
}

describe("readConfig", () => {
  let dir: string;
  let readConfig: (program: Command, alternate?: string) => Promise<void>;

  before(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "attw-config-"));
    ({ readConfig } = await import(pathToFileURL(path.resolve(directoryPath, "../../dist/readConfig.js")).href));
  });
  after(() => rm(dir, { recursive: true, force: true }));

  async function run(config: object, args: string[] = []) {
    const configPath = path.join(dir, ".attw.json");
    await writeFile(configPath, JSON.stringify(config));
    const program = createProgram().parse(args, { from: "user" });
    await readConfig(program, configPath);
    return program.opts();
  }

  test("command line flags win over the config file", async () => {
    const config = { format: "table-flipped", profile: "esm-only", summary: true, emoji: true, quiet: false };
    const opts = await run(config, ["--format", "json", "--profile", "node16", "--no-summary", "--no-emoji", "-q"]);
    assert.deepStrictEqual(
      [opts.format, opts.profile, opts.summary, opts.emoji, opts.quiet],
      ["json", "node16", false, false, true],
    );
  });

  test("--summary and --no-summary win over the config file", async () => {
    assert.strictEqual((await run({ summary: true }, ["--summary"])).summary, true);
    assert.strictEqual((await run({ summary: true }, ["--no-summary"])).summary, false);
    assert.strictEqual((await run({ summary: false }, ["--summary"])).summary, true);
    assert.strictEqual((await run({ summary: false })).summary, false);
    assert.strictEqual((await run({ emoji: false }, ["--emoji"])).emoji, true);
  });

  test("the config file still replaces defaults", async () => {
    const config = { format: "table-flipped", profile: "esm-only", summary: false, definitelyTyped: false };
    const opts = await run(config);
    assert.deepStrictEqual(
      [opts.format, opts.profile, opts.summary, opts.definitelyTyped],
      ["table-flipped", "esm-only", false, false],
    );
  });

  test("array options from the command line and the config file are combined", async () => {
    const opts = await run({ ignoreRules: ["missing-export-equals"] }, ["--ignore-rules", "false-cjs"]);
    assert.deepStrictEqual(opts.ignoreRules, ["false-cjs", "missing-export-equals"]);
  });

  test("invalid config values are rejected even when the flag is given", async () => {
    await assert.rejects(
      run({ ignoreRules: ["nope"] }, ["--ignore-rules", "false-cjs"]),
      /'ignoreRules' argument 'nope'/,
    );
    await assert.rejects(run({ profile: "bogus" }, ["--profile", "node16"]), /'profile' argument 'bogus'/);
    await assert.rejects(run({ configPath: "other.json" }), /cannot set "configPath"/);
  });

  test("help and version are ignored, other keys are kept", async () => {
    const opts = await run({ help: true, version: true, notAnOption: 1 });
    assert.deepStrictEqual([opts.help, opts.version, opts.notAnOption], [undefined, undefined, 1]);
  });

  test("attw --format json prints JSON when the config file sets another format", async () => {
    const configPath = path.join(dir, "other.json");
    await writeFile(configPath, JSON.stringify({ format: "table-flipped" }));
    let stdout;
    try {
      stdout = execFileSync(process.execPath, [attw, ajv, "--config-path", configPath, "--format", "json"], {
        encoding: "utf8",
        maxBuffer: 1024 * 1024 * 1024,
        env: { ...process.env, FORCE_COLOR: "0" },
      });
    } catch (error) {
      stdout = (error as SpawnSyncReturns<string>).stdout;
    }
    assert.strictEqual(JSON.parse(stdout).analysis.packageName, "ajv");
  });
});
