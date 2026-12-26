/** Shared by the pagination tests and the validation on real public data. */
import type { ConsumerCheckpoint } from "../paginated-consumer.ts";

/**
 * Collect admitted rows and cancel after the second page, like a user who stops a long read.
 *
 * @param ids - Receives the ids in the order in which they are admitted.
 * @returns Options for `consumePaginated`.
 */
export function cancelAfterTwoPages(ids: string[]) {
  const controller = new AbortController();
  return {
    signal: controller.signal,
    /** Record one page, and cancel once two pages are complete. */
    onPage(rows: readonly string[], checkpoint: ConsumerCheckpoint) { ids.push(...rows); if (checkpoint.pages === 2) controller.abort(); },
  };
}
