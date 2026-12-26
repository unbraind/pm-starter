/** Shared fingerprint of a tracker for the tests and the comparison script. */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Hash the durable files of a tracker. Caches that the host derives itself are left out.
 *
 * @param root - Tracker directory, or a folder below it.
 * @returns One line per entry, equal only when every durable byte is equal.
 */
export function fingerprint(root: string): string {
  return readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    .filter((entry) => !["runtime", "locks", "search", "extensions"].includes(entry.name))
    .map((entry) => `${entry.name}:${entry.isDirectory() ? fingerprint(join(root, entry.name))
      : createHash("sha256").update(readFileSync(join(root, entry.name))).digest("hex")}`).join("\n");
}
