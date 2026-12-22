/**
 * Shared test support for installing this package into a scratch tracker.
 *
 * The pinned pm host refuses `extension install <live directory>` once the
 * package directory scan exceeds its entry cap (a dependency bump can push the
 * checkout over it), and its own remedy is to install from an npm pack
 * archive: the same artifact shape real consumers install. Packing once into a
 * temporary directory keeps the three consumer tests identical and independent
 * of the checkout's file count.
 */

import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/** Repository root that owns the package manifest and the pinned pm host. */
const packageRoot = resolve(import.meta.dirname, "..", "..");

/**
 * Install this package into a scratch tracker from its npm pack archive.
 *
 * Packs the package (without lifecycle scripts) into a throwaway directory and
 * installs that archive with the pinned pm host's `package install`, returning
 * the install result so callers keep asserting its exit status and diagnostics.
 *
 * @param pmRoot - Absolute path of the scratch tracker's `.agents/pm` root.
 * @returns The spawn result of the install command for status and stderr checks.
 */
export function installPackagedExtension(pmRoot: string): SpawnSyncReturns<string> {
  const cli = join(packageRoot, "node_modules/@unbrained/pm-cli/dist/cli.js");
  const archiveDir = mkdtempSync(join(tmpdir(), "starter-package-archive-"));
  try {
    spawnSync("npm", ["pack", "--ignore-scripts", "--pack-destination", archiveDir], {
      cwd: packageRoot,
      encoding: "utf8",
      shell: process.platform === "win32",
    });
    const [archive] = readdirSync(archiveDir);
    return spawnSync(process.execPath, [cli, "--path", pmRoot, "package", "install", join(archiveDir, archive)], { encoding: "utf8" });
  } finally {
    rmSync(archiveDir, { recursive: true, force: true });
  }
}
