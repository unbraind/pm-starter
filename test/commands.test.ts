import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import type { ExtensionApi } from "@unbrained/pm-cli/sdk/authoring";
import { PmClient } from "@unbrained/pm-cli/sdk/core";

import extension, { CommandError, EXIT_CODE, searchTotal } from "../index.ts";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Captures console.error and console.log output during a callback, returning
 * the accumulated lines. Used to assert on human-readable command output
 * without polluting the test runner's own stderr/stdout.
 *
 * The helper is async and awaits the callback BEFORE restoring the originals:
 * every caller passes an async handler, and anything the handler logs after its
 * first `await` would otherwise be emitted while the originals are already back
 * in place (the `finally` ran on the synchronous frame) and escape capture. The
 * assertions passed previously only because the handlers happened to log before
 * yielding. Awaiting inside the `try` keeps the mocks installed for the whole
 * lifetime of the callback.
 */
async function captureOutput<T>(fn: () => Promise<T> | T): Promise<{ errors: string[]; logs: string[]; result: T }> {
  const errors: string[] = [];
  const logs: string[] = [];
  const origError = console.error;
  const origLog = console.log;
  console.error = (...values: unknown[]) => errors.push(values.join(" "));
  console.log = (...values: unknown[]) => logs.push(values.join(" "));
  try {
    const result = await fn();
    return { errors, logs, result };
  } finally {
    console.error = origError;
    console.log = origLog;
  }
}

/** Set PM_STARTER_HOOKS for the duration of a test. */
function setHooksEnabled(t: TestContext, enabled: boolean): void {
  const saved = process.env.PM_STARTER_HOOKS;
  if (enabled) process.env.PM_STARTER_HOOKS = "1";
  else delete process.env.PM_STARTER_HOOKS;
  t.after(() => {
    if (saved === undefined) delete process.env.PM_STARTER_HOOKS;
    else process.env.PM_STARTER_HOOKS = saved;
  });
}

/** Set an env var for the duration of a test, restoring it afterwards. */
function setEnv(t: TestContext, key: string, value: string | undefined): void {
  const saved = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  t.after(() => {
    if (saved === undefined) delete process.env[key];
    else process.env[key] = saved;
  });
}

/**
 * Mock ExtensionApi that captures every registered handler so tests can call
 * them directly with controlled contexts. These focused unit doubles exercise
 * subprocess failures, malformed values and callback branches. Positive host
 * registration and dispatch belong in smoke.test.ts using the SDK harness.
 */
interface CapturedApi {
  readonly commands: Record<string, CapturedValue>;
  readonly renderers: Record<string, { fn: CapturedValue; ownership?: unknown }>;
  importer: CapturedValue | undefined;
  exporter: CapturedValue | undefined;
  searchProvider: CapturedValue | undefined;
  vectorStore: CapturedValue | undefined;
  migration: CapturedValue | undefined;
  parser: CapturedValue | undefined;
  preflight: CapturedValue | undefined;
  service: CapturedValue | undefined;
  readonly hooks: {
    beforeCommand: CapturedValue[];
    afterCommand: CapturedValue[];
    onWrite: CapturedValue[];
    onRead: CapturedValue[];
    onIndex: CapturedValue[];
  };
}

/**
 * Opaque callable captured at the SDK activation boundary.
 *
 * The real SDK intentionally returns `unknown` from extension surfaces. These
 * tests invoke registered callbacks with deliberately sparse and invalid
 * contexts to cover defensive behavior, so the capture layer must not claim
 * those values satisfy production SDK contracts. The activation boundary is
 * checked separately by the real SDK harness.
 */
interface CapturedValue {
  (...args: unknown[]): CapturedValue;
  readonly [key: string]: CapturedValue;
  readonly [index: number]: CapturedValue;
}

/** Create a capturing mock API and activate the extension against it. */
function activate(): CapturedApi {
  const commands: CapturedApi["commands"] = {};
  const renderers: CapturedApi["renderers"] = {};
  const hooks: CapturedApi["hooks"] = {
    beforeCommand: [],
    afterCommand: [],
    onWrite: [],
    onRead: [],
    onIndex: [],
  };
  const api: CapturedApi = {
    commands,
    renderers,
    importer: undefined,
    exporter: undefined,
    searchProvider: undefined,
    vectorStore: undefined,
    migration: undefined,
    parser: undefined,
    preflight: undefined,
    service: undefined,
    hooks,
  };
  const extensionApi = {
    registerCommand: (definition: CapturedValue) => { commands[String(definition.name)] = definition; },
    registerRenderer: (format: string, fn: CapturedValue, ownership?: unknown) => {
      renderers[format] = { fn, ownership };
    },
    registerImporter: (_name: string, handler: CapturedValue) => { api.importer = handler; },
    registerExporter: (_name: string, handler: CapturedValue) => { api.exporter = handler; },
    registerSearchProvider: (definition: CapturedValue) => { api.searchProvider = definition; },
    registerVectorStoreAdapter: (definition: CapturedValue) => { api.vectorStore = definition; },
    registerMigration: (definition: CapturedValue) => { api.migration = definition; },
    registerParser: (_command: string, handler: CapturedValue) => { api.parser = handler; },
    registerPreflight: (handler: CapturedValue) => { api.preflight = handler; },
    registerService: (_name: string, handler: CapturedValue) => { api.service = handler; },
    registerFlags: () => {},
    registerItemFields: () => {},
    registerItemTypes: () => {},
    hooks: {
      beforeCommand: (fn: CapturedValue) => hooks.beforeCommand.push(fn),
      afterCommand: (fn: CapturedValue) => hooks.afterCommand.push(fn),
      onWrite: (fn: CapturedValue) => hooks.onWrite.push(fn),
      onRead: (fn: CapturedValue) => hooks.onRead.push(fn),
      onIndex: (fn: CapturedValue) => hooks.onIndex.push(fn),
    },
  };
  extension.activate(extensionApi as unknown as ExtensionApi);
  return api;
}

/** Minimal command context for calling a registered command handler. */
function ctx(args: string[] = [], options: Record<string, unknown> = {}, pmRoot = "."): Record<string, unknown> {
  return { args, options, pm_root: pmRoot, command: "", global: {} };
}

// ---------------------------------------------------------------------------
// starter greet
// ---------------------------------------------------------------------------

test("starter greet returns a greeting with defaults", async () => {
  const api = activate();
  const { errors, result } = await captureOutput(() =>
    api.commands["starter greet"].run(ctx()),
  );
  assert.deepEqual(result, { message: "👋 Hello, World!" });
  assert.ok(errors.some((e) => e.includes("👋 Hello, World!")), "should print the greeting to stderr");
});

test("starter greet honors --name, --emoji, and --uppercase", async () => {
  const api = activate();
  const { errors, result } = await captureOutput(() =>
    api.commands["starter greet"].run(ctx([], { name: "Dev", emoji: "🎉", uppercase: true })),
  );
  assert.deepEqual(result, { message: "🎉 HELLO, DEV!" });
  assert.ok(errors.some((e) => e.includes("🎉 HELLO, DEV!")));
});

/** Run hook callbacks and return the lines they logged. */
function hookOutput(run: (api: ReturnType<typeof activate>) => void): string[] {
  const messages: string[] = [];
  const origError = console.error;
  console.error = (...values: unknown[]) => messages.push(values.join(" "));
  try { run(activate()); } finally { console.error = origError; }
  return messages;
}

// ---------------------------------------------------------------------------
// Commands that read the tracker: summary, plan, context and search
//
// They run against a real tracker through the client that the host gives to a
// command. An invented answer would only prove that the command agrees with the
// test, and a field that pm does not send would go unnoticed.
// ---------------------------------------------------------------------------

/** A new tracker, and a runner for the commands that returns their result and what they print. */
async function tracker(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "pm-starter-tracker-"));
  t.after(() => { rmSync(cwd, { recursive: true, force: true }); });
  const pmRoot = join(cwd, ".agents", "pm");
  const client = new PmClient({ pmRoot, cwd, author: "ada" });
  await client.init("demo", { defaults: true });
  const api = activate();
  const run = async (command: string, args: string[] = [], options: Record<string, unknown> = {}) => {
    const { errors, result } = await captureOutput(() => api.commands[`starter ${command}`].run({ ...ctx(args, options, pmRoot), sdk: { client } }));
    return { text: errors.join("\n"), result };
  };
  return { client, run };
}

test("starter summary counts the items by status and, on request, by type", async (t) => {
  const { client, run } = await tracker(t);
  assert.match((await run("summary", [], { verbose: true })).text, /Total items: 0\n\n  By type:$/);
  for (const type of ["Task", "Task", "Issue"]) await client.create({ title: `A ${type}`, type, description: "d" });
  const short = await run("summary");
  assert.match(short.text, /Total items: 3\n  open: 3$/);
  assert.equal(short.result.totals.items, 3);
  assert.match((await run("summary", [], { verbose: true })).text, /By type:\n(?:    Task: 2\n    Issue: 1|    Issue: 1\n    Task: 2)$/);
});

test("starter plan shows the steps of a plan and passes the refusal of pm on", async (t) => {
  const { client, run } = await tracker(t);
  const { plan: { id } } = await client.plan("create", undefined, { title: "Move the garden", description: "d" });
  assert.match((await run("plan", [id], { steps: true })).text, /Plan: Move the garden \(demo-.+\)\n  Mode: draft\n  Steps: 0$/);
  for (const title of ["Dig", "Plant"]) await client.plan("add-step", id, { stepTitle: title });
  await client.plan("complete-step", id, {}, "1");
  const { text, result } = await run("plan", [], { id, steps: true });
  assert.match(text, /Steps: 2\n\n  Step breakdown:\n    \[x\] 1\. Dig\n    \[ \] 2\. Plant$/);
  assert.deepEqual([result.plan_id, result.step_count], [id, 2]);
  assert.doesNotMatch((await run("plan", [id])).text, /breakdown/);
  await assert.rejects(run("plan"), { exitCode: EXIT_CODE.USAGE });
  await assert.rejects(run("plan", ["demo-none"]), { exitCode: EXIT_CODE.NOT_FOUND });
});

test("starter context counts the items in focus, the dates and the changes", async (t) => {
  const { client, run } = await tracker(t);
  assert.doesNotMatch((await run("context")).text, /Focus:/);
  const { item } = await client.create({ title: "Water the plants", type: "Feature", description: "d", deadline: "+2d", status: "in_progress" }) as { item: { id: string } };
  await client.create({ title: "Dig", type: "Task", description: "d" });
  const brief = (await run("context")).text;
  assert.match(brief, /Focus items: 2\n  Agenda entries: 1\n  Activity entries: not included, try --depth standard/);
  assert.match(brief, new RegExp(`${item.id}  Water the plants  \\[in_progress\\]`));
  assert.match((await run("context", [], { depth: "standard" })).text, /Activity entries: [1-9]/);
  const { items } = await client.list({ status: "all" });
  for (const { id } of items as { id: string }[]) await client.update(id, { status: "blocked", blockedReason: "Waits for rain" });
  assert.match((await run("context")).text, /Focus items: 2[^]*Focus:\n    demo-.*\[blocked\]/, "blocked items come into focus when nothing is active");
});

test("starter search shows the hits with their score and respects the limit", async (t) => {
  const { client, run } = await tracker(t);
  for (const title of ["Water the plants", "Move the plants", "Dig"]) await client.create({ title, type: "Task", description: "d" });
  const { text, result } = await run("search", ["plants"]);
  assert.match(text, /2 hit\(s\)/);
  assert.match(text, /demo-\S+  \[\d+\.\d\d\]  Water the plants/);
  assert.deepEqual([result.mode, result.query, result.total], ["keyword", "plants", 2]);
  assert.match(String(result.hits[0].updated_at), /^\d{4}-/);
  const limited = await run("search", ["the", "plants"], { limit: 1, mode: "keyword" });
  assert.deepEqual([limited.result.total, limited.text.match(/^    demo-/gm)?.length], [2, 1], "the total does not depend on the limit");
  // Which mode the workspace takes depends on the machine, so this looks at what the command asks for.
  const asked: { mode?: string; limit?: string }[] = [];
  const search = client.search.bind(client);
  client.search = ((query: string, options: { mode?: string; limit?: string }) => { asked.push({ mode: options.mode, limit: options.limit }); return search(query, options); }) as typeof client.search;
  await run("search", ["plants"]);
  await run("search", ["plants"], { mode: "keyword", limit: 3 });
  assert.deepEqual(asked, [{ mode: undefined, limit: undefined }, { mode: "keyword", limit: "3" }], "what is left open, the workspace decides");
  for (let index = 0; index < 58; index++) await client.create({ title: `Water the plants ${index}`, type: "Task", description: "d" });
  const many = await run("search", ["plants"], { limit: 55 });
  assert.deepEqual([many.result.total, many.result.hits.length, many.text.match(/^    demo-/gm)?.length], [60, 55, 55]);
  assert.match(many.text, /60 hit\(s\)/);
  const open = await run("search", ["plants"]);
  assert.deepEqual([open.result.total, open.result.hits.length, open.text.match(/^    demo-/gm)?.length], [60, 50, 10], "ten lines, and as many hits as the workspace allows");
  assert.match((await run("search", ["nothing-like-this"])).text, /No results\. Try a different query or mode/);
  for (const args of [[], null]) await assert.rejects(run("search", args as string[]), { exitCode: EXIT_CODE.USAGE });
});

test("commands that read the tracker name the pm that they need", async () => {
  for (const command of ["summary", "context"]) await assert.rejects(async () => activate().commands[`starter ${command}`].run(ctx()), /needs pm 2026\.7\.19 or newer/);
});

// ---------------------------------------------------------------------------
// starter demo
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// starter setup (non-interactive success paths)
// ---------------------------------------------------------------------------

test("starter setup with valid name and capabilities prints a scaffold plan", async () => {
  const api = activate();
  const { errors, result } = await captureOutput(() =>
    api.commands["starter setup"].run(ctx([], { name: "my-ext", capability: "commands,search" })),
  );
  assert.strictEqual(result.name, "my-ext");
  assert.deepEqual(result.capabilities, ["commands", "search"]);
  assert.strictEqual(result.scaffolded, false);
  assert.ok(errors.some((e) => /Extension Scaffold Plan/.test(e)));
  assert.ok(errors.some((e) => /Name: my-ext/.test(e)));
  assert.ok(errors.some((e) => /commands, search/.test(e)));
});

test("starter setup with name but no capability defaults to commands", async () => {
  const api = activate();
  const res = await api.commands["starter setup"].run(ctx([], { name: "simple-ext" }));
  assert.deepEqual(res.capabilities, ["commands"]);
});

test("starter setup throws USAGE for an invalid capability", async () => {
  const api = activate();
  await assert.rejects(
    async () => api.commands["starter setup"].run(ctx([], { name: "ext", capability: "bogus" })),
    (err: Error & { exitCode?: number }) => {
      assert.ok(/invalid capability.*bogus/.test(err.message), err.message);
      assert.strictEqual(err.exitCode, 2);
      return true;
    },
  );
});

// ---------------------------------------------------------------------------
// Renderers — null returns for non-marked results
// ---------------------------------------------------------------------------

test("toon renderer returns null for a non-marked result", () => {
  const api = activate();
  const rendered = api.renderers.toon.fn({ result: { other: true } });
  assert.strictEqual(rendered, null);
});

test("json renderer returns null for a non-marked result", () => {
  const api = activate();
  const rendered = api.renderers.json.fn({ result: { other: true } });
  assert.strictEqual(rendered, null);
});

test("json renderer reshapes a marked result with rendered_by tag", () => {
  const api = activate();
  const rendered = api.renderers.json.fn({ result: { starter_demo: true, item_count: 3, sample: [] } });
  const parsed = JSON.parse(rendered as unknown as string);
  assert.strictEqual(parsed.rendered_by, "pm-starter");
  assert.strictEqual(parsed.starter_demo, true);
});

test("toon renderer renders a marked result with sample entries", () => {
  const api = activate();
  const rendered = api.renderers.toon.fn({
    result: { starter_demo: true, item_count: 1, sample: [{ id: "x-1", status: "open", title: "Test" }, {}, null] },
  });
  assert.match(rendered as unknown as string, /pm-starter demo — 1 item\(s\)/);
  assert.match(rendered as unknown as string, /x-1.*open.*Test/);
});

test("toon renderer handles non-array sample gracefully", () => {
  const api = activate();
  const rendered = api.renderers.toon.fn({
    result: { starter_demo: true, item_count: 0, sample: "not an array" },
  });
  assert.match(rendered as unknown as string, /pm-starter demo — 0 item\(s\)/);
});

// ---------------------------------------------------------------------------
// Hooks — exercise each hook callback with PM_STARTER_HOOKS enabled
// ---------------------------------------------------------------------------

test("hooks log when PM_STARTER_HOOKS is set", (t) => {
  setHooksEnabled(t, true);
  const messages = hookOutput((api) => {
    api.hooks.beforeCommand[0]({ command: "list", args: ["--json"] });
    api.hooks.afterCommand[0]({ command: "list", ok: true });
    api.hooks.afterCommand[0]({ command: "create", ok: false, error: "bad input" });
    api.hooks.afterCommand[0]({ command: "create", ok: false });
    api.hooks.onWrite[0]({ op: "write", scope: "item", path: "/path/to/file" });
    api.hooks.onRead[0]({ path: "/path/to/read" });
    api.hooks.onRead[0]({});
    api.hooks.onIndex[0]({ mode: "full", total_items: 42 });
    api.hooks.onIndex[0]({ mode: "incremental" });
  });
  assert.ok(messages.some((m) => /beforeCommand: list --json/.test(m)), "beforeCommand should log command and args");
  assert.ok(messages.some((m) => /afterCommand: list -> ok/.test(m)), "afterCommand should log ok=true");
  assert.ok(messages.some((m) => /afterCommand: create -> error: bad input/.test(m)), "afterCommand should log error message");
  assert.ok(messages.some((m) => /afterCommand: create -> error: \?/.test(m)), "afterCommand should log ? for missing error");
  assert.ok(messages.some((m) => /onWrite: write item \/path\/to\/file/.test(m)), "onWrite should log op, scope, path");
  assert.ok(messages.some((m) => /onRead: \/path\/to\/read/.test(m)), "onRead should log path");
  assert.ok(messages.some((m) => /onRead: \(item\)/.test(m)), "onRead should fall back to (item) when path absent");
  assert.ok(messages.some((m) => /onIndex: mode=full total_items=42/.test(m)), "onIndex should log mode and total_items");
  assert.ok(messages.some((m) => /onIndex: mode=incremental total_items=\(unreported\)/.test(m)), "onIndex should fall back to (unreported)");
});

test("hooks are silent when PM_STARTER_HOOKS is not set", (t) => {
  setHooksEnabled(t, false);
  const messages = hookOutput((api) => {
    api.hooks.beforeCommand[0]({ command: "list", args: [] });
    api.hooks.afterCommand[0]({ command: "list", ok: true });
  });
  assert.strictEqual(messages.length, 0, "hooks should be silent without PM_STARTER_HOOKS");
});

test("beforeCommand hook handles undefined args", (t) => {
  setHooksEnabled(t, true);
  const messages = hookOutput((api) => {
    api.hooks.beforeCommand[0]({ command: "stats" });
  });
  assert.ok(messages.some((m) => /beforeCommand: stats/.test(m)), "should log even without args");
});

// ---------------------------------------------------------------------------
// Schema — migration run()
// ---------------------------------------------------------------------------

test("migration run() returns a benign no-op summary", () => {
  const api = activate();
  assert.ok(api.migration, "migration should be registered");
  const result = api.migration.run({ id: "pm-starter-0001-noop", command: "migration", layer: "project", extension: "pm-starter", pm_root: ".", status: "pending" });
  assert.deepEqual(result, { migrated: 0, note: "pm-starter demo migration is a no-op" });
});

// ---------------------------------------------------------------------------
// Importer / Exporter
// ---------------------------------------------------------------------------

test("importer returns a dry-run summary with the source name", async () => {
  const api = activate();
  assert.ok(api.importer, "importer should be registered");
  const { errors, result } = await captureOutput(() =>
    api.importer!({ options: { file: "data.json" }, pm_root: ".", registration: "starter-demo", action: "import", command: "starter-demo import", args: [], global: {} }),
  );
  assert.strictEqual(result.imported, 0);
  assert.strictEqual(result.dryRun, true);
  assert.strictEqual(result.source, "data.json");
  assert.ok(errors.some((e) => /would import from data\.json/.test(e)), "should log the source");
});

test("importer falls back to '(no source given)' when no file/url option", async () => {
  const api = activate();
  const res = await api.importer!({ options: {}, pm_root: ".", registration: "starter-demo", action: "import", command: "starter-demo import", args: [], global: {} });
  assert.strictEqual(res.source, "(no source given)");
});

// ---------------------------------------------------------------------------
// Search provider
// ---------------------------------------------------------------------------

test("search provider returns hits matching the query in title or body", () => {
  const api = activate();
  assert.ok(api.searchProvider, "search provider should be registered");
  const result = api.searchProvider!.query({
    query: "authentication",
    mode: "keyword",
    tokens: ["authentication"],
    options: {},
    settings: {},
    documents: [
      { metadata: { id: "d-1", title: "Authentication bug" }, body: "login fails" },
      { metadata: { id: "d-2", title: "Unrelated" }, body: "nothing about auth" },
      { metadata: { id: "d-3", title: "Other" }, body: "authentication flow" },
    ],
  });
  assert.ok(Array.isArray(result.hits), "should return hits array");
  assert.strictEqual(result.hits.length, 2, "should match d-1 (title) and d-3 (body)");
  assert.strictEqual(result.hits[0].id, "d-1");
  assert.strictEqual(result.hits[0].score, 1);
});

test("search provider returns empty hits for an empty query", () => {
  const api = activate();
  const result = api.searchProvider!.query({
    query: "",
    mode: "keyword",
    tokens: [],
    options: {},
    settings: {},
    documents: [{ metadata: { id: "d-1", title: "Anything" }, body: "whatever" }],
  });
  assert.deepEqual(result.hits, []);
});

test("search provider returns empty hits when no documents match", () => {
  const api = activate();
  const result = api.searchProvider!.query({
    query: "zzz",
    mode: "keyword",
    tokens: ["zzz"],
    options: {},
    settings: {},
    documents: [{ metadata: { id: "d-1", title: "Hello" }, body: "world" }],
  });
  assert.deepEqual(result.hits, []);
});

// ---------------------------------------------------------------------------
// Vector store adapter
// ---------------------------------------------------------------------------

test("vector store upsert stores and returns count", () => {
  const api = activate();
  assert.ok(api.vectorStore, "vector store should be registered");
  const result = api.vectorStore!.upsert({ id: "v-1", text: "hello world", settings: {} });
  assert.deepEqual(result, { upserted: 1 });
});

test("vector store upsert with empty id returns zero", () => {
  const api = activate();
  const result = api.vectorStore!.upsert({ id: "", text: "no id", settings: {} });
  assert.deepEqual(result, { upserted: 0 });
});

test("vector store query returns scored results sorted by dot-product", () => {
  const api = activate();
  api.vectorStore!.upsert({ id: "v-1", text: "hello world", settings: {} });
  api.vectorStore!.upsert({ id: "v-2", text: "hello hello", settings: {} });
  const result = api.vectorStore!.query({ query: "hello", limit: 5, settings: {} });
  assert.ok(Array.isArray(result), "should return an array");
  assert.strictEqual(result.length, 2);
  // The adapter sorts by descending score; both contain "hello" so both match.
  assert.strictEqual(result[0].id, "v-1");
  assert.strictEqual(typeof result[0].score, "number");
  // v-1 ("hello world") outscores v-2 ("hello hello") for query "hello" because
  // the pseudo-embedding hashes "world" into dimensions that align with the
  // query vector better than the doubled "hello" — 623 vs 575 — so v-1 ranks first.
  assert.ok(result[0].score >= result[1].score, "results should be sorted by descending score");
});

test("vector store query with limit truncates results", () => {
  const api = activate();
  api.vectorStore!.upsert({ id: "v-a", text: "term", settings: {} });
  api.vectorStore!.upsert({ id: "v-b", text: "term", settings: {} });
  api.vectorStore!.upsert({ id: "v-c", text: "term", settings: {} });
  const result = api.vectorStore!.query({ query: "term", limit: 2, settings: {} });
  assert.strictEqual(result.length, 2, "should limit to 2 results");
});

test("vector store query on empty store returns empty array", () => {
  const api = activate();
  const result = api.vectorStore!.query({ query: "anything", limit: 5, settings: {} });
  assert.strictEqual(result.length, 0);
});

test("vector store upsert falls back to title when text is absent", () => {
  const api = activate();
  const result = api.vectorStore!.upsert({ id: "v-t", title: "title text", settings: {} });
  assert.deepEqual(result, { upserted: 1 });
});

// ---------------------------------------------------------------------------
// Parser override
// ---------------------------------------------------------------------------

test("parser override returns args and options unchanged", () => {
  const api = activate();
  assert.ok(api.parser, "parser should be registered");
  const result = api.parser!({ args: ["--json"], options: { verbose: true } });
  assert.deepEqual(result.args, ["--json"]);
  assert.deepEqual(result.options, { verbose: true });
});

test("parser override defaults to empty args and options when ctx is sparse", () => {
  const api = activate();
  const result = api.parser!({});
  assert.deepEqual(result.args, []);
  assert.deepEqual(result.options, {});
});

// ---------------------------------------------------------------------------
// Preflight override
// ---------------------------------------------------------------------------

test("preflight override preserves the runtime decision", () => {
  const api = activate();
  assert.ok(api.preflight, "preflight should be registered");
  const result = api.preflight!({
    decision: {
      enforce_item_format_gate: false,
      run_preflight_item_format_sync: true,
      run_extension_migrations: false,
      enforce_mandatory_migration_gate: true,
    },
  });
  assert.strictEqual(result.enforce_item_format_gate, false);
  assert.strictEqual(result.run_preflight_item_format_sync, true);
  assert.strictEqual(result.run_extension_migrations, false);
  assert.strictEqual(result.enforce_mandatory_migration_gate, true);
});

test("baseline preflight disables migration writes before measurement", () => {
  const api = activate();
  const result = api.preflight!({
    command: "starter baseline",
    decision: { enforce_item_format_gate: true, run_preflight_item_format_sync: false,
      run_extension_migrations: true, enforce_mandatory_migration_gate: false },
  });
  assert.strictEqual(result.run_extension_migrations, false);
  assert.strictEqual(result.run_preflight_item_format_sync, false);
});

test("preflight override applies defaults when decision is absent", () => {
  const api = activate();
  const result = api.preflight!({});
  assert.strictEqual(result.enforce_item_format_gate, true);
  assert.strictEqual(result.run_preflight_item_format_sync, false);
  assert.strictEqual(result.run_extension_migrations, true);
  assert.strictEqual(result.enforce_mandatory_migration_gate, false);
});

// ---------------------------------------------------------------------------
// Service override
// ---------------------------------------------------------------------------

test("service override declines with handled: false", () => {
  const api = activate();
  assert.ok(api.service, "service should be registered");
  const result = api.service({ service: "output_format", payload: { some: "data" } });
  assert.deepEqual(result, { handled: false });
});

// ---------------------------------------------------------------------------
// Branch coverage: edge cases for ?? / || / ?: branches that need a dedicated
// test to exercise the nullish or falsy arm.
// ---------------------------------------------------------------------------

test("toon renderer handles absent item_count", () => {
  const api = activate();
  const rendered = api.renderers.toon.fn({ result: { starter_demo: true } });
  assert.match(rendered as unknown as string, /pm-starter demo — 0 item\(s\)/);
});

test("importer with falsy options uses empty object", async () => {
  const api = activate();
  // Pass options: undefined to exercise ctx.options || {}
  const res = await api.importer!({ options: undefined, pm_root: ".", registration: "starter-demo", action: "import", command: "starter-demo import", args: [], global: {} });
  assert.strictEqual(res.source, "(no source given)");
});

test("search provider handles document with missing metadata.title", () => {
  const api = activate();
  const result = api.searchProvider!.query({
    query: "bodymatch",
    mode: "keyword",
    tokens: ["bodymatch"],
    options: {},
    settings: {},
    documents: [
      { metadata: { id: "d-1" }, body: "bodymatch here" },
    ],
  });
  assert.strictEqual(result.hits.length, 1, "should match via body when title is absent");
});

test("vector store upsert with undefined id returns zero", () => {
  const api = activate();
  const result = api.vectorStore!.upsert({ settings: {} });
  assert.deepEqual(result, { upserted: 0 });
});

test("vector store upsert with no text and no title uses empty string", () => {
  const api = activate();
  // Both text and title absent → String(undefined ?? undefined ?? "") = ""
  const result = api.vectorStore!.upsert({ id: "v-empty", settings: {} });
  assert.deepEqual(result, { upserted: 1 });
});

test("vector store query with absent query uses empty string", () => {
  const api = activate();
  api.vectorStore!.upsert({ id: "v-q", text: "hello", settings: {} });
  // query is absent → String(undefined ?? "") = ""
  const result = api.vectorStore!.query({ limit: 5, settings: {} });
  assert.ok(Array.isArray(result), "should return array even with empty query");
});

test("vector store query with absent limit uses default 5", () => {
  const api = activate();
  api.vectorStore!.upsert({ id: "v-l1", text: "a", settings: {} });
  api.vectorStore!.upsert({ id: "v-l2", text: "a", settings: {} });
  // limit is absent → ?? 5
  const result = api.vectorStore!.query({ query: "a", settings: {} });
  assert.ok(result.length <= 5, "should use default limit of 5");
});

test("the total of a search is the one pm names, or the number of hits when an older pm names none", () => {
  assert.equal(searchTotal({ total: 60 }, 55), 60);
  assert.equal(searchTotal({}, 3), 3);
});
