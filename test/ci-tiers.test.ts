/** Execute the path classifier and keep CI tiers honest for new starter clones. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, matchesGlob } from "node:path";
import test from "node:test";
import { parseDocument } from "yaml";

interface Step { name?: string; run?: string; uses?: string; if?: string }
interface Workflow {
  on: Record<string, { paths?: string[] }>;
  jobs: Record<string, { "runs-on": string; "timeout-minutes": number; steps: Step[]; strategy?: { matrix: Record<string, unknown> } }>;
}

/** Strict parsing rejects duplicate keys and malformed workflows. */
function workflow(path: string): Workflow {
  const parsed = parseDocument(readFileSync(new URL("../" + path, import.meta.url), "utf8"), { strict: true, uniqueKeys: true });
  assert.deepEqual(parsed.errors, [], path);
  assert.deepEqual(parsed.warnings, [], path);
  return parsed.toJS() as Workflow;
}

const ci = workflow(".github/workflows/ci.yml");

/** Check the release gate's direct npm stages without running the release gate. */
function hasChangelogStage(script: string | undefined): boolean {
  const stages = script?.split("&&").map(stage =>
    /^(?:npm[ \t]+run[ \t]+([\w:-]+)|(pm health) --strict-exit --require-merge-drivers)$/u.exec(stage.trim())?.slice(1).find(Boolean)) ?? [];
  return stages.every(Boolean) && stages.includes("changelog:check");
}

test("documentation and tracker changes retain health, privacy and input checks", () => {
  const steps = ci.jobs.test.steps;
  const health = steps.find(step => step.name === "Verify tracked pm project health");
  assert.ok(health?.run?.split(/\r?\n/u).includes("./node_modules/.bin/pm health --strict-exit --require-merge-drivers"));
  const docs = steps.find(step => step.name === "Check documentation and tracker changes");
  assert.equal(docs?.if, "steps.changes.outputs.code != 'true'");
  const commands = docs?.run?.trim().split(/\r?\n/u).map(line => line.trim());
  assert.ok(commands?.includes("npm run changelog:check"));
  assert.ok(commands?.includes("node --test test/identity-audit.test.ts test/sdk-floor.test.ts"));
});

test("the Node 26 code tier checks the changelog through its npm gate and after Bun installation", () => {
  const steps = ci.jobs.test.steps;
  const npmGate = steps.find(step => step.run === "npm run release:check");
  const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    scripts: Record<string, string>;
  };
  assert.ok(hasChangelogStage(scripts["release:check"]), "release:check must invoke changelog:check");
  const bunInstall = steps.findIndex(step => step.run === "bun install --no-save");
  const bunCheck = steps.findIndex(step => step.run === "bun run changelog:check");
  assert.ok(bunInstall >= 0 && bunCheck > bunInstall);
  const condition = "steps.changes.outputs.code == 'true' && matrix.node-version == 26";
  assert.equal(npmGate?.if, condition);
  assert.equal(steps[bunInstall]?.if, condition);
  assert.equal(steps[bunCheck]?.if, condition);
});

test("a missing, lookalike or masked changelog stage cannot satisfy the release gate contract", () => {
  for (const decoy of [
    "npm run build",
    "npm run changelog:check-extra",
    'echo "text && npm run changelog:check && text"',
    "# skipped && npm run changelog:check",
    "npm run changelog:check || true",
    "npm\nrun changelog:check",
  ]) {
    assert.equal(hasChangelogStage(`npm run build && ${decoy} && npm run verify:release-publish-attestation`), false, decoy);
  }
});

test("changelog documentation records the default verdict and the strict command", () => {
  for (const path of ["README.md", "docs/ci-tiers.md"]) {
    const text = readFileSync(new URL("../" + path, import.meta.url), "utf8").replace(/\s+/gu, " ");
    assert.ok(text.includes("Unreleased-only changes pass the default check and report `pending_only`."), path);
    assert.ok(text.includes("`npm run changelog:check -- --check-pending`"), path);
  }
});

test("NUL-delimited classifier keeps docs cheap and executable tracker files in the code tier", { skip: process.platform === "win32" && "The workflow classifier runs in Ubuntu Bash" }, t => {
  const root = mkdtempSync(join(tmpdir(), "ci-paths-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const script = ci.jobs.test.steps.find(step => step.name === "Detect code changes")?.run;
  assert.ok(script);
  // A tiny git shim emits the exact diff protocol without depending on a remote.
  const git = join(root, "git");
  writeFileSync(git, '#!/bin/sh\ncat "$CI_PATH_INPUT"\n', { mode: 0o755 });
  for (const [paths, expected] of [
    [["README.md", "docs/example.json", ".agents/pm/tasks/example.toon"], false],
    [[".agents/pm/nested/check.ts"], true], [[".agents/pm/check.mjs"], true],
    [["docs/line\nbreak.md", "index.ts"], true], [["old-source.ts", "docs/moved.md"], true],
  ] as const) {
    writeFileSync(join(root, "input"), paths.join("\0") + "\0");
    writeFileSync(join(root, "output"), "");
    execFileSync("/bin/bash", ["-c", script], { env: { ...process.env, PATH: root + ":" + process.env.PATH,
      GITHUB_EVENT_NAME: "pull_request", BASE_SHA: "base", HEAD_SHA: "head", RUNNER_TEMP: root,
      CI_PATH_INPUT: join(root, "input"), GITHUB_OUTPUT: join(root, "output") } });
    assert.equal(readFileSync(join(root, "output"), "utf8"), `code=${expected}\n`);
  }
});

test("deep defaults to hosted runners and separates full installer graphs", () => {
  for (const path of [".github/workflows/ci-deep.yml"]) {
    const deep = workflow(path).jobs.deep;
    assert.equal(deep["runs-on"], "${{ vars.PM_LOCAL_DEEP == 'on' && fromJSON('[\"self-hosted\",\"pm-local\"]') || 'ubuntu-latest' }}");
    assert.deepEqual(deep.strategy?.matrix, { "node-version": [22, 26], runtime: ["npm", "bun"] });
    assert.equal(deep["timeout-minutes"], 120);
    const gates = deep.steps.filter(step => step.run === "npm run release:check" || step.run === "bun run release:check");
    assert.deepEqual(gates.map(gate => gate.run).sort(), ["bun run release:check", "npm run release:check"]);
    for (const gate of gates) assert.ok(gate.if?.includes(`matrix.runtime == '${gate.run!.startsWith("npm") ? "npm" : "bun"}'`));
    for (const step of deep.steps) if (step.uses) assert.match(step.uses, /@[a-f0-9]{40}$/);
  }
});

test("CodeQL skips prose but includes executable tracker changes", () => {
  const codeql = workflow(".github/workflows/codeql.yml");
  for (const event of ["push", "pull_request"]) {
    const patterns = codeql.on[event].paths!;
    assert.ok(patterns);
    for (const [path, expected] of [["README.md", false], ["docs/example.json", false], [".agents/pm/tasks/example.toon", false],
      [".agents/pm/check.ts", true], [".agents/pm/nested/check.mjs", true], ["index.ts", true]] as const) {
      const selected = patterns.reduce((value, pattern) => matchesGlob(path, pattern.replace(/^!/, "")) ? !pattern.startsWith("!") : value, false);
      assert.equal(selected, expected, path);
    }
  }
});

test("all root and shipped workflow YAML parses strictly", () => {
  for (const directory of [".github/workflows/"]) {
    for (const name of readdirSync(new URL("../" + directory, import.meta.url))) {
      if (/\.ya?ml$/.test(name)) workflow(directory + name);
    }
  }
});
