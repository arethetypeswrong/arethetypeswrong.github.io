import assert from "node:assert";
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { Writable } from "node:stream";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const directoryPath = path.dirname(fileURLToPath(import.meta.url));

// Regression test for #279: `write` must resolve only once the writable has
// actually handled the data, not merely when the source string is exhausted —
// otherwise a buffered stdout pipe can be truncated on exit.
test("write resolves only after the writable has flushed the data", async () => {
  const { write } = await import(pathToFileURL(path.resolve(directoryPath, "../../dist/write.js")).href);

  const chunks: string[] = [];
  let release: (() => void) | undefined;
  const out = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(chunk.toString());
      // Defer completion to simulate a pipe that hasn't drained yet.
      release = () => callback();
    },
  });

  let resolved = false;
  const promise = write("hello", out).then(() => {
    resolved = true;
  });

  await new Promise((r) => setImmediate(r));
  assert.equal(resolved, false, "write() resolved before the writable flushed");

  release!();
  await promise;
  assert.equal(resolved, true);
  assert.equal(chunks.join(""), "hello\n");
});

test("write ignores a closed pipe but rejects on other errors", async () => {
  const { write } = await import(pathToFileURL(path.resolve(directoryPath, "../../dist/write.js")).href);

  const failingWith = (code: string) =>
    new Writable({
      write(_chunk, _encoding, callback) {
        callback(Object.assign(new Error(code), { code }));
      },
    });

  const closedPipe = failingWith("EPIPE");
  await write("hello", closedPipe);
  await write("again", closedPipe);

  await assert.rejects(write("hello", failingWith("ENOSPC")), { code: "ENOSPC" });

  // "error" events are emitted after the write callback; none should be unhandled.
  await new Promise((r) => setImmediate(r));
});

// `attw ... | head` closes stdout before all of the output is written.
for (const format of ["json", "table-flipped"]) {
  test(`exits quietly when stdout is closed early (-f ${format})`, async () => {
    const attw = path.resolve(directoryPath, "../../dist/index.js");
    const tarball = path.resolve(directoryPath, "../../../core/test/fixtures/@apollo__client-3.7.16.tgz");
    const child = spawn(process.execPath, [attw, tarball, "-f", format], { stdio: ["ignore", "pipe", "pipe"] });

    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
    child.stdout.destroy();

    const [exitCode] = await once(child, "close");
    assert.equal(stderr, "");
    assert.equal(exitCode, 1);
  });
}
