export * from "./laboratories.ts";
export * from "./recipes.ts";
export * from "./baselines.ts";
export * from "./paginated-consumer.ts";
import type { CommandHandlerContext, ExtensionApi } from "@unbrained/pm-cli/sdk";
/**
 * Semantic exit codes this package throws via {@link CommandError}.
 *
 * Mirrored from the SDK contract rather than imported, because a
 * standalone-installed extension cannot resolve the SDK at runtime. pm's command
 * runtime only honors a thrown error's numeric `exitCode`, so mapping a failure
 * to one of these is what produces a clean, semantic non-zero exit instead of a
 * generic one.
 */
export declare const EXIT_CODE: {
    readonly GENERIC_FAILURE: 1;
    readonly USAGE: 2;
    readonly NOT_FOUND: 3;
};
/**
 * Error type that carries the numeric exit code pm's command runtime expects.
 *
 * pm's extension runtime re-invokes the handler and exits with a generic code
 * for a thrown {@link Error}; only an error exposing a numeric `exitCode` is
 * treated as a cleanly-handled, semantic non-zero exit (see {@link EXIT_CODE}).
 * Every intentional failure path in this package therefore throws a
 * {@link CommandError}.
 */
export declare class CommandError extends Error {
    /** Numeric exit code pm's runtime reads off the thrown error (see {@link EXIT_CODE}). */
    exitCode: number;
    constructor(message: string, exitCode?: number);
}
/** How many items match a search. pm before 2026.12.30 names the total only when there are more hits than it returned. */
export declare function searchTotal(answer: {
    total?: number;
}, returned: number): number;
/**
 * Read a boolean option honoring both the kebab-case long flag and the
 * camelCase key the runtime may normalize it to (e.g. `--dry-run` -> `dryRun`).
 * Without this, `ctx.options["dry-run"]` can silently be `undefined`.
 */
export declare function optionEnabled(options: Record<string, unknown>, ...keys: string[]): boolean;
/** Read a string option, trying multiple key spellings; returns undefined if absent. */
export declare function optionString(options: Record<string, unknown>, ...keys: string[]): string | undefined;
/** Read a positive integer option from either the SDK's numeric or string form. */
export declare function optionPositiveInteger(options: Record<string, unknown>, fallback: number, ...keys: string[]): number;
/**
 * The outcome of a workspace read: either the rows, or the reason there are none.
 *
 * A bare `Array` return cannot express this. `[]` is also the correct answer for
 * a genuinely empty workspace, so every caller that received `[]` had to guess,
 * and all of them guessed "empty" — the demo reported `item_count: 0` and the
 * exporter emitted `[]` with `exported: 0`, both announcing success for a read
 * that failed. Logging the cause to stderr does not help, because a return value
 * is what the caller branches on. Discriminating the two cases is what lets a
 * failed read stay failed all the way to the exit code.
 */
export type PmReadOutcome = {
    readonly ok: true;
    readonly items: Array<Record<string, unknown>>;
} | {
    readonly ok: false;
    readonly reason: string;
};
/**
 * Read the whole tracker through the host SDK, preserving explicit failure.
 *
 * listAllComplete uses certifyCompleteListResult for strict, full, unbounded
 * delivery. One call checks each item against its durable stream before any row
 * reaches a command or exporter. It reads every byte and replays only records that
 * no earlier check verified, so it stays fast in a tracker with thousands of items.
 * No runtime SDK import or pm/git subprocess is required.
 */
export declare function readPmItems(ctx: Pick<CommandHandlerContext, "sdk">): Promise<PmReadOutcome>;
declare const _default: {
    name: string;
    version: string;
    activate(api: ExtensionApi): void;
};
export default _default;
//# sourceMappingURL=index.d.ts.map