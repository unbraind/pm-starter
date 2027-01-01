/** The options of the importer and the exporters in the packed package, run by the real pm host. */
import assert from "node:assert/strict";
import test from "node:test";

import { installedHost, scratchTracker } from "./support/extension-install.ts";

/** What `pm contracts --flags-only` reports about one option. */
interface Flag { readonly flag: string; readonly value_type: string; readonly value_name?: string; readonly description: string }

test("importer and exporters take their options with a space and with =, show them and refuse an unknown one", async (t) => {
  const { scratch, pmRoot, client } = await scratchTracker(t, "starter-options-");
  await client.create({ title: "Option probe", type: "Task" });
  const pm = installedHost(scratch, pmRoot);

  for (const [option, value] of [["--file", "data.json"], ["--url", "https://example.com/data.json"]] as const) {
    for (const args of [[option, value], [`${option}=${value}`]]) {
      const imported = pm("starter-demo", "import", ...args, "--json");
      assert.equal(imported.status, 0, imported.stderr);
      assert.deepEqual(JSON.parse(imported.stdout), { imported: 0, dryRun: true, source: value });
    }
  }
  for (const args of [["--operation", "mutate"], ["--operation=mutate"]]) {
    const refused = pm("starter-lab", "export", ...args, "--json");
    assert.equal(refused.status, 1, refused.stderr);
    assert.equal((JSON.parse(refused.stdout) as { code: string }).code, "laboratory_refused");
  }
  const invalid = pm("starter-lab", "export", "--operation", "delete", "--json");
  assert.equal(invalid.status, 2, invalid.stderr);
  assert.match((JSON.parse(invalid.stdout) as { remediation: string }).remediation, /^Use --operation read\|mutate;/, "the remedy works for the exporter too");
  const compact = pm("starter-demo", "export", "--compact");
  assert.equal(compact.status, 0, compact.stderr);
  const [line] = compact.stdout.split("\n");
  assert.deepEqual((JSON.parse(line!) as { title: string }[]).map(({ title }) => title), ["Option probe"]);
  const indented = pm("starter-demo", "export");
  assert.equal(indented.status, 0, indented.stderr);
  assert.match(indented.stdout, /^\[\n {2}\{\n/, "indented without the option, as before");

  for (const [command, expected] of Object.entries({
    "starter-demo import": [["--file", "string", "path"], ["--url", "string", "url"]],
    "starter-demo export": [["--compact", "boolean", undefined]],
    "starter-lab export": [["--operation", "string", "operation"]],
  })) {
    const contract = JSON.parse(pm("contracts", "--command", command, "--flags-only", "--json").stdout) as { command_flags: { flags: Flag[] }[] };
    const { flags } = contract.command_flags[0]!;
    assert.deepEqual(flags.map(({ flag, value_type, value_name }) => [flag, value_type, value_name]), expected);
    const help = pm(...command.split(" "), "--help").stdout;
    for (const { flag, description } of flags) assert.ok(help.includes(flag) && description.length > 0, `${command} ${flag}: ${help}`);
    for (const option of ["--fiel=data.json", "--fiel"]) {
      const unknown = pm(...command.split(" "), option);
      assert.equal(unknown.status, 2, `${command} ${option}: ${unknown.stdout}`);
      assert.match(unknown.stderr, /Unknown option '--fiel'/);
    }
  }
});
