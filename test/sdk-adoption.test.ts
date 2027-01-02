import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { PmClient, createExtensionCommandSdk, readHistoryAnalyticsWindow } from "@unbrained/pm-cli/sdk";
import { CommandError, readPmItems } from "../index.ts";
import { fingerprint } from "../scripts/tracker-fingerprint.ts";
import { harness, nativeTracker } from "./support/tracker.ts";

/** Initialize a real tracker outside git and remove it after its test. */
async function tracker(t: TestContext) {
  const { directory, pmRoot, client } = await nativeTracker(t, "sdk", "sdk-test");
  process.env.PATH = directory; // No pm or git executable: reads must use the host SDK.
  return { directory, pmRoot, client, sdk: createExtensionCommandSdk(pmRoot, client) };
}


/** Both callers of the reader, the command and the exporter, must pass its refusal on. */
async function assertCallersRefuse(pmRoot: string, sdk: ReturnType<typeof createExtensionCommandSdk>, refusal: typeof CommandError | RegExp): Promise<void> {
  const ext = await harness();
  await assert.rejects(ext.runCommand({ command: "starter demo", pmRoot, sdk }), refusal);
  await assert.rejects(ext.runExporter({ exporter: "starter-demo", pmRoot }), refusal);
}

test("host SDK reads complete full bodies and terminal items without pm or git, leaving durable state unchanged", async (t) => {
  const { client, sdk, pmRoot } = await tracker(t);
  const first = await client.create({ title: "First", type: "Task", body: "Full body" });
  await client.create({ title: "Closed", type: "Task", status: "closed", closeReason: "Test terminal inclusion" });
  await client.create({ title: "Canceled", type: "Task", status: "canceled", closeReason: "Test terminal inclusion" });
  const before = fingerprint(pmRoot);
  const ext = await harness();
  const demo = await ext.runCommand({ command: "starter demo", pmRoot, sdk });
  assert.equal(demo.exitCode, undefined);
  const rows = await readPmItems({ sdk });
  assert.ok(rows.ok);
  assert.equal(rows.items.length, 3);
  assert.equal(rows.items.find((item) => item.id === first.item.id)?.body, "Full body");
  assert.deepEqual(demo.result, { starter_demo: true, item_count: 3,
    sample: rows.items.map(({ id, title, status }) => ({ id, title, status })) });
  const savedLog = console.log;
  const output: string[] = [];
  console.log = (value: unknown) => { output.push(String(value)); };
  try {
    const exported = await ext.runExporter({ exporter: "starter-demo", pmRoot });
    assert.equal(exported.exitCode, undefined);
    assert.deepEqual(exported.result, { exported: 3, format: "json" });
    assert.deepEqual(JSON.parse(output.join("\n")), rows.items.map(({ id, title, type, status }) => ({ id, title, type, status })));
    const [indented] = output.splice(0);
    await ext.runExporter({ exporter: "starter-demo", options: { compact: true }, pmRoot });
    assert.deepEqual(output, [JSON.stringify(JSON.parse(indented!))]);
  } finally { console.log = savedLog; }
  assert.equal(fingerprint(pmRoot), before);
});

test("missing SDK and failed real SDK reads remain explicit failures, including both callers", async (t) => {
  assert.match((await readPmItems({})).ok ? "" : JSON.stringify(await readPmItems({})), /ctx.sdk/);
  const { directory, sdk: initializedSdk } = await tracker(t);
  assert.deepEqual(await readPmItems({ sdk: initializedSdk }), { ok: true, items: [] });
  const pmRoot = join(directory, "uninitialized");
  const sdk = createExtensionCommandSdk(pmRoot, new PmClient({ pmRoot, noExtensions: true }));
  const failed = await readPmItems({ sdk });
  assert.equal(failed.ok, false);
  await assertCallersRefuse(pmRoot, sdk, CommandError);
});

test("fresh verified history refuses corruption after SDK event-index and complete-list caches are primed", async (t) => {
  const { client, sdk, pmRoot } = await tracker(t);
  const { item } = await client.create({ title: "Integrity probe", type: "Task" });
  assert.ok((await readPmItems({ sdk })).ok);
  const cache = await readHistoryAnalyticsWindow(pmRoot, { since: "2000-01-01T00:00:00.000Z" });
  assert.equal(cache.receipt.source, "history_event_index");
  assert.ok(cache.events.some((event) => event.item_id === item.id));
  const historyPath = join(pmRoot, "history", `${item.id}.jsonl`);
  const original = readFileSync(historyPath, "utf8");
  const record: Record<string, unknown> = JSON.parse(original.trim());
  record.record_hash = "0".repeat(64);
  const corrupt = `${JSON.stringify(record)}\n`;
  assert.equal(corrupt.length, original.length, "same-size corruption defeats size-only cache checks");
  writeFileSync(historyPath, corrupt);
  const result = await readPmItems({ sdk });
  assert.deepEqual(result, { ok: false, reason: `history integrity verification failed: history/${item.id}.jsonl (history_chain_invalid)` });
  await assertCallersRefuse(pmRoot, sdk, /history integrity/);
  assert.equal(readFileSync(historyPath, "utf8"), corrupt, "failed read never repairs history");
});

test("SDK completeness refuses an unreadable item rather than returning a shortened workspace", async (t) => {
  const { client, sdk, pmRoot } = await tracker(t);
  const { item } = await client.create({ title: "Unreadable probe", type: "Task" });
  assert.ok((await readPmItems({ sdk })).ok);
  writeFileSync(join(pmRoot, "tasks", `${item.id}.toon`), "invalid tracker item");
  const result = await readPmItems({ sdk });
  assert.equal(result.ok, false);
  await assertCallersRefuse(pmRoot, sdk, CommandError);
});
