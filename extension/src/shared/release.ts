/**
 * Whether redacted text may leave the extension.
 *
 * A typed message with incomplete name detection is shown for review first: a
 * person can read a message. A document is not attached at all: nobody reads
 * thirty pages for a name the patterns missed.
 */
import type { StatusInfo } from "./protocol";

type Status = Pick<StatusInfo, "state" | "detail"> | null | undefined;

/** The server's name detection is off or its model is not loaded yet. */
export function namesDegraded(status: Status): boolean {
  return (
    status?.state === "degraded" && (status.detail === "names" || status.detail === "names-off")
  );
}

/**
 * Why a document may not be attached, or null when it may: "names-off" and
 * "names" come from the server's state, "fallback" from the scrub itself (the
 * NER engine was down, or the name model did not score every piece).
 */
export function documentBlock(
  result: { fallbackMode: boolean; namesComplete: boolean } | null | undefined,
  status: Status,
): "names-off" | "names" | "fallback" | null {
  if (status?.state === "degraded" && status.detail === "names-off") return "names-off";
  if (status?.state === "degraded" && status.detail === "names") return "names";
  if (result && (result.fallbackMode || !result.namesComplete)) return "fallback";
  return null;
}
