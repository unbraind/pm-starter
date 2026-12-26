/**
 * Behavioral coverage for the docstring gate script.
 *
 * The gate is a release gate measured at the package's 100% thresholds, so a
 * test asserts both the clean path (the real repository passes) and the
 * violation path (an undocumented declaration is reported), the CLI entry point
 * that writes streams and sets the exit code, and the {@link runScriptEntry}
 * guard in each of its branches. Every assertion runs against {@link runGate}'s
 * returned strings or captured process streams, never against the analyzer
 * directly, so a regression in the gate's own wiring surfaces here rather than
 * only at release time.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { main, runGate, runScriptEntry } from "../scripts/docstring-gate.ts";

/**
 * Absolute path to `scripts/docstring-gate.ts`, matching what
 * `fileURLToPath(import.meta.url)` resolves to inside the script module so the
 * `process.argv[1]` guard in {@link runScriptEntry} evaluates to true.
 */
const SCRIPT_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "docstring-gate.ts");

test("docstring gate runGate returns success for the real repository root", () => {
  const root = resolve(import.meta.dirname, "..");
  const result = runGate(root);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /docstring-gate:.*file\(s\).*documented/);
  assert.equal(result.stderr, "");
});

test("docstring gate runGate reports violations for an undocumented source", () => {
  const root = mkdtempSync(join(tmpdir(), "pm-starter-docstring-"));
  try {
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "a.ts"), "export function undocumented(): void {}\n");
    const result = runGate(root);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /undocumented: no docstring/);
    assert.equal(result.stdout, "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("docstring gate main writes violations to stderr and sets the exit code", () => {
  const root = mkdtempSync(join(tmpdir(), "pm-starter-docstring-main-"));
  try {
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "a.ts"), "export function undocumented(): void {}\n");
    const originalExitCode = process.exitCode;
    const originalStdoutWrite = process.stdout.write.bind(process.stdout);
    const originalStderrWrite = process.stderr.write.bind(process.stderr);
    let stdout = "";
    let stderr = "";
    process.stdout.write = ((chunk: string | Uint8Array): boolean => {
      stdout += chunk.toString();
      return true;
    }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: string | Uint8Array): boolean => {
      stderr += chunk.toString();
      return true;
    }) as typeof process.stderr.write;
    process.exitCode = undefined;
    let observedExitCode: number | string | undefined;
    try {
      main(root);
    } finally {
      observedExitCode = process.exitCode;
      process.stdout.write = originalStdoutWrite;
      process.stderr.write = originalStderrWrite;
      process.exitCode = originalExitCode;
    }
    assert.equal(observedExitCode, 1);
    assert.equal(stdout, "");
    assert.match(stderr, /undocumented: no docstring/);
    // main appends the newline so the next release:check step starts on its own
    // line rather than butting against this gate output.
    assert.match(stderr, /\n$/, "stderr must be newline-terminated");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** Run one entry point on the real repository with a given argv[1]; return its output and exit code, and put all back. */
function runEntry(run: (root: string) => void, argv1: string | undefined = process.argv[1]): { stdout: string; exitCode: typeof process.exitCode } {
  const saved = { argv1: process.argv[1], exitCode: process.exitCode, write: process.stdout.write.bind(process.stdout) };
  let stdout = "";
  process.argv[1] = argv1 as string;
  process.stdout.write = ((chunk: string | Uint8Array): boolean => { stdout += chunk.toString(); return true; }) as typeof process.stdout.write;
  process.exitCode = undefined;
  try {
    run(resolve(import.meta.dirname, ".."));
    return { stdout, exitCode: process.exitCode };
  } finally {
    process.argv[1] = saved.argv1; process.stdout.write = saved.write; process.exitCode = saved.exitCode;
  }
}

test("docstring gate main writes a success line to stdout and exits 0", () => {
  // The real repository is fully documented, so main() takes the success path, which the violation-only test cannot reach.
  const { stdout, exitCode } = runEntry(main);
  assert.equal(exitCode, 0);
  assert.match(stdout, /docstring-gate:.*documented\.\n$/);
});

test("runScriptEntry does nothing unless argv[1] is this script", () => {
  for (const argv1 of [undefined, "/some/other/script.ts"]) assert.deepEqual(runEntry(() => { process.argv[1] = argv1 as string; runScriptEntry(resolve(import.meta.dirname, "..")); }), { stdout: "", exitCode: undefined }, String(argv1));
});

test("runScriptEntry runs main when argv[1] matches the script path", () => {
  const { stdout, exitCode } = runEntry(runScriptEntry, SCRIPT_PATH);
  assert.equal(exitCode, 0);
  assert.match(stdout, /docstring-gate:.*documented\.\n$/);
});
