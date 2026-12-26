/** Real native trackers and host dispatchers shared by the SDK acceptance tests. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { PmClient } from "@unbrained/pm-cli/sdk";
import { createExtensionTestHarness } from "@unbrained/pm-cli/sdk/testing";
import extension from "../../index.ts";

/** Put one environment variable back, also when it did not exist before. */
function restore(name: "PATH" | "GIT_CEILING_DIRECTORIES", value: string | undefined): void {
  if (value === undefined) delete process.env[name]; else process.env[name] = value;
}

/** Initialize a real tracker that sees no enclosing git repository, and remove it after its test. */
export async function nativeTracker(t: TestContext, name: string, prefix: string) {
  const directory = mkdtempSync(join(tmpdir(), `starter-${name}-`));
  const savedPath = process.env.PATH;
  const savedCeiling = process.env.GIT_CEILING_DIRECTORIES;
  process.env.GIT_CEILING_DIRECTORIES = dirname(directory);
  t.after(() => {
    restore("PATH", savedPath); restore("GIT_CEILING_DIRECTORIES", savedCeiling);
    rmSync(directory, { recursive: true, force: true });
  });
  const pmRoot = join(directory, ".agents/pm");
  const client = new PmClient({ pmRoot, noExtensions: true, author: `${name}-test` });
  await client.init(prefix, { defaults: true, mergeFence: false, agentGuidance: "skip" });
  return { directory, pmRoot, client };
}

/** Dispatch through the real host with every capability that the manifest grants. */
export function harness() {
  return createExtensionTestHarness(extension, { capabilities: ["commands", "renderers", "hooks", "schema", "importers", "search", "parser", "preflight", "services"] });
}

/** The host must not run extension migrations before a read-only starter command. */
export async function assertNoMigrations(host: Awaited<ReturnType<typeof harness>>, command: string, pmRoot: string): Promise<void> {
  const preflight = await host.runPreflightOverride({ command, args: [], options: {}, global: {}, pm_root: pmRoot,
    decision: { enforce_item_format_gate: true, run_preflight_item_format_sync: false, run_extension_migrations: true, enforce_mandatory_migration_gate: false } });
  assert.equal(preflight.decision.run_extension_migrations, false);
}
