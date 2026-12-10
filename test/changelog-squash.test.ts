/** Exercise the package's changelog commands across a dependency squash and release. */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { type TestContext } from "node:test";

const root = resolve(import.meta.dirname, "..");
const { scripts } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  scripts: Record<string, string>;
};
const releaseHooks = ["changelog:full", "changelog:check", "release:notes"] as const;
const headingOption = /(?<=\s)--date-(?:from-version|fallback(?:\s+|=)\d{4}-\d{2}-\d{2})(?=\s|$)/u;
const publishedBullet = "- Bump fixture from 1.0.0 to 1.0.1 ([#11](https://github.com/unbraind/pm-starter/pull/11))";
const pendingBullet = "- Bump fixture from 1.0.1 to 1.0.2";
const linkedBullet = pendingBullet + " ([#12](https://github.com/unbraind/pm-starter/pull/12))";

/** Copy the package hooks with the requested heading policy and all other flags intact. */
function withHeadingOption(source: Record<string, string>, option: string): Record<string, string> {
  return Object.fromEntries(releaseHooks.map(name => {
    assert.match(source[name], headingOption, name);
    return [name, source[name].replace(headingOption, option)];
  }));
}

/** Exercise dependency squash and release using a self-contained synthetic version history. */
async function exerciseDependencySquash(t: TestContext, sourceScripts: Record<string, string>): Promise<void> {
  // Daily Release can pin the real release's heading before running this test.
  // The fixture uses a different, untagged version and must derive its own date.
  const fixtureScripts = withHeadingOption(sourceScripts, "--date-from-version");
  const cwd = mkdtempSync(join(tmpdir(), "starter-changelog-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const stepSummary = join(cwd, "step-summary.md");
  const options = {
    cwd,
    encoding: "utf8" as const,
    env: {
      ...process.env,
      HOME: cwd,
      GIT_CONFIG_GLOBAL: devNull,
      GIT_CONFIG_NOSYSTEM: "1",
      PM_TELEMETRY_DISABLED: "1",
      PM_SENTRY_DISABLED: "1",
      GITHUB_OUTPUT: undefined,
      GITHUB_STEP_SUMMARY: stepSummary,
    },
  };
  const changelog = join(cwd, "CHANGELOG.md");
  let commitDate = "2026-01-01T12:00:00Z";

  /** Run an isolated fixture Git command using a synthetic identity. */
  function git(...args: string[]): string {
    return execFileSync("git", [
      "-c", "user.name=Fixture Maintainer", "-c", "user.email=maintainer@example.invalid",
      ...args,
    ], {
      ...options,
      env: { ...options.env, GIT_AUTHOR_DATE: commitDate, GIT_COMMITTER_DATE: commitDate },
    }).trimEnd();
  }

  /** Run an actual package script and return its output and status for assertions. */
  function runScript(name: string, ...args: string[]) {
    const result = spawnSync("npm", ["run", "--silent", name, "--", ...args], {
      ...options,
      shell: process.platform === "win32",
    });
    assert.ifError(result.error);
    return result;
  }

  /** Verify the exit decision and JSON receipt without allowing a file write. */
  function check(status: number, snapshot: string, classification?: string, ...args: string[]): string {
    const result = runScript("changelog:check", "--json", ...args);
    assert.equal(result.status, status, result.stderr);
    const receipt = JSON.parse(result.stdout) as { changed: boolean; classification?: string };
    assert.equal(receipt.changed, status !== 0);
    assert.equal(receipt.classification, classification);
    assert.equal(readFileSync(changelog, "utf8"), snapshot);
    return result.stderr;
  }

  /** Represent a real package dependency version change in Git. */
  function writeManifest(version: string, dependencyVersion: string): void {
    writeFileSync(join(cwd, "package.json"), JSON.stringify({
      name: "starter-changelog-fixture", version, scripts: fixtureScripts, devDependencies: { fixture: dependencyVersion },
    }));
  }

  git("init", "--initial-branch=main");
  symlinkSync(join(root, "node_modules"), join(cwd, "node_modules"), "junction");
  writeManifest("2026.1.1", "1.0.1");
  execFileSync("npx", [
    "--no-install", "pm", "init", "fixture", "--defaults", "--preset", "minimal",
    "--agent-guidance", "skip", "--no-merge-fence", "--pm-path", ".agents/pm",
  ], { ...options, shell: process.platform === "win32" });
  const publishedSection = `## 2026.1.1 - 2026-01-01\n\n### Dependencies\n\n${publishedBullet}\n`;
  writeFileSync(changelog, `# Changelog\n\n${publishedSection}`);
  git("add", "package.json", "CHANGELOG.md");
  const bot = "--author=dependabot[bot] <dependabot@users.noreply.github.com>";
  git("commit", bot, "-m", "chore(deps-dev): bump fixture from 1.0.0 to 1.0.1 (#11)");
  git("tag", "v2026.1.1");

  git("switch", "-c", "dependabot/npm_and_yarn/fixture");
  commitDate = "2026-01-02T12:00:00Z";
  writeManifest("2026.1.1", "1.0.2");
  const subject = "chore(deps-dev): bump fixture from 1.0.1 to 1.0.2";
  git("commit", bot, "-am", subject);
  const refresh = runScript("changelog:full");
  assert.equal(refresh.status, 0, refresh.stderr);
  const prSnapshot = readFileSync(changelog, "utf8");
  assert.equal(prSnapshot, `# Changelog\n\n## Unreleased\n\n### Dependencies\n\n${pendingBullet}\n\n${publishedSection}`);
  git("commit", "-am", "Regenerate CHANGELOG.md");
  const prTree = git("rev-parse", "HEAD^{tree}");

  await t.test("the refreshed PR passes with no drift", () => {
    check(0, prSnapshot);
  });

  git("switch", "main");
  git("merge", "--squash", "dependabot/npm_and_yarn/fixture");
  git("commit", bot, "-m", subject + " (#12)");
  assert.equal(git("rev-parse", "HEAD^{tree}"), prTree);

  await t.test("the same tree passes after squash with a pending-only receipt", () => {
    assert.match(check(0, prSnapshot, "pending_only"), /Drift classification: pending_only/u);
    const strictDiff = check(1, prSnapshot, "tracker_changed", "--check-pending");
    assert.ok(strictDiff.includes("+" + linkedBullet), strictDiff);
  });

  await t.test("release preparation preserves history and versions the linked dependency entry", () => {
    writeManifest("2026.1.2", "1.0.2");
    const regenerate = runScript("changelog:full");
    assert.equal(regenerate.status, 0, regenerate.stderr);
    const releasedSnapshot = readFileSync(changelog, "utf8");
    assert.equal(releasedSnapshot,
      `# Changelog\n\n## 2026.1.2 - 2026-01-02\n\n### Dependencies\n\n${linkedBullet}\n\n${publishedSection}`);
    const notes = runScript("release:notes");
    assert.equal(notes.status, 0, notes.stderr);
    assert.ok(notes.stdout.includes(linkedBullet), notes.stdout);
    assert.ok(readFileSync(stepSummary, "utf8").includes(linkedBullet));
    git("commit", "-am", "Release v2026.1.2");
    git("tag", "v2026.1.2");
    check(0, releasedSnapshot, undefined, "--check-pending");

    const stale = releasedSnapshot.replace(publishedBullet, "- Bump fixture without a PR link");
    writeFileSync(changelog, stale);
    check(1, stale, "tracker_changed");
  });
}

test("a dependency squash only changes Unreleased until release preparation", t =>
  exerciseDependencySquash(t, scripts));

test("a dependency squash keeps its version date with Daily Release's rewritten hooks", t =>
  // The pinned pm-ops prepare hook replaces --date-from-version with this
  // fallback on re-prepare. pm-starter already passes --include-empty.
  exerciseDependencySquash(t, withHeadingOption(scripts, "--date-fallback 2026-12-10")));
