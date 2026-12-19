/**
 * Chunked, parallel scrubbing for large inputs (the "attach all documents" /
 * compare-several-contracts case). A single /scrub over a 50k blob makes the
 * backend fan out ~5 sequential-ish cloud-LLM chunks in one HTTP request; behind
 * Cloudflare's ~100s edge timeout on a non-streamed response that request tips
 * over and the whole send fails closed ("nothing sent"). Splitting the text into
 * pieces that each cost ~1 cloud chunk and scrubbing them as PARALLEL, short
 * /scrub requests keeps every request well under the edge limit and makes the
 * wall-time the slowest piece instead of the sum.
 *
 * The pieces are merged back into one self-consistent scrub result with a
 * VALUE-AWARE placeholder namespace: the same person/IBAN/amount appearing in
 * several documents collapses to the same placeholder, so the model sees a
 * coherent set of entities across the documents (essential for "compare these
 * five offers"). Fail-closed: if any piece can't be scrubbed, the whole thing
 * throws, exactly like the single-call path - the caller never sends partial or
 * unscrubbed text.
 */

import { scrubText, type Entity, type ScrubOptions, type ScrubResult } from "@/lib/quonApi";

export { SCRUB_PIECE_CHARS, splitForScrub } from "@/lib/redaction-core/chunk";
import { SCRUB_PIECE_CHARS, splitForScrub } from "@/lib/redaction-core/chunk";

/** Above this total we split; at or below it a single /scrub is fine. */
export const SCRUB_SPLIT_THRESHOLD = 12000;
/** Max concurrent /scrub requests. Measured on the live stack with 25x8k
 *  pieces (a 200k attachment): without OpenRouter throughput-routing on the
 *  PII calls, raising this makes things worse (one underlying provider queued
 *  per key: 3->78s, 6->116s). With routing, 6 is the knee: 3->82s, 6->54s,
 *  10->105s (collapses again). Don't change this without re-measuring both
 *  legs. */
export const SCRUB_CONCURRENCY = 6;
/** Told when a piece failed and is about to be retried. `attempt` is the number
 *  of the attempt about to run (2 = first retry), so it reads as "2 of 3". */
export type ScrubRetryReporter = (info: {
  attempt: number;
  attempts: number;
  error: unknown;
}) => void;

/** Per-piece retry attempts. Splitting a big attachment into N pieces means N
 *  chances for a TRANSIENT failure (a mobile-network blip, an OpenRouter
 *  rate-limit on the user's sub-key, an edge hiccup) - and fail-closed means one
 *  failed piece aborts the whole send. Retrying each piece a few times with
 *  backoff turns those transient failures into success instead of a dead send.
 *  (The backend already degrades LLM->NER internally and returns 200, so a piece
 *  only rejects on a real network/timeout/5xx - exactly what retry recovers.) */
const SCRUB_PIECE_ATTEMPTS = 3;

async function scrubPieceWithRetry(
  text: string,
  options: ScrubOptions | undefined,
  attempts: number,
  onRetry?: ScrubRetryReporter,
): Promise<ScrubResult> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await scrubText(text, options);
    } catch (e) {
      lastErr = e;
      if (i < attempts - 1) {
        // Report it. A piece that times out and retries silently, with a 180s
        // per-request timeout and 3 attempts, stalls a send for ~9 minutes
        // showing nothing but a ticking clock - to the user that is "hangs with
        // no error", indistinguishable from a dead UI.
        onRetry?.({ attempt: i + 2, attempts, error: e });
        // Backoff: 400ms, 800ms, ... - long enough to clear a rate-limit window /
        // a brief network stall without making the whole send feel stuck.
        await new Promise((res) => setTimeout(res, 400 * 2 ** i));
      }
    }
  }
  throw lastErr;
}

/** Run `tasks` with a bounded number in flight, preserving result order. Any
 *  rejection propagates (fail-closed) after in-flight tasks settle. */
async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

const placeholderRe = /\[([A-ZÄÖÜ_]+)_(\d+)\]/g;

/**
 * Fold several independently-scrubbed pieces into one result with a shared,
 * value-aware placeholder namespace. Within each piece, every local placeholder
 * `[TYPE_n]` is rewritten to a global `[TYPE_k]`, where the same (type, value)
 * always maps to the same global placeholder across pieces. A piece whose value
 * or one of its spellings an earlier piece reported joins that entity, and the
 * entity collects every spelling. Returns the joined scrubbed text + the
 * de-duplicated entity list. Exported for testing.
 */
export function mergeScrubPieces(pieces: Array<Pick<ScrubResult, "scrubbed" | "entities">>): {
  scrubbed: string;
  entities: Entity[];
} {
  const spellingToGlobal = new Map<string, Entity>(); // "TYPE\0spelling" -> global entity
  const nextByType = new Map<string, number>();
  const entities: Entity[] = [];

  const globalFor = (type: string, local: Entity): string => {
    const spellings = [local.value, ...(local.spellings ?? [])];
    let entity = spellings
      .map((v) => spellingToGlobal.get(`${type}\0${v}`))
      .find((e) => e !== undefined);
    if (!entity) {
      const n = (nextByType.get(type) ?? 0) + 1;
      nextByType.set(type, n);
      entity = {
        type,
        value: local.value,
        placeholder: `[${type}_${n}]`,
        confidence: local.confidence,
      };
      entities.push(entity);
    }
    for (const v of spellings) {
      const key = `${type}\0${v}`;
      if (!spellingToGlobal.has(key)) spellingToGlobal.set(key, entity);
      if (v !== entity.value && !entity.spellings?.includes(v)) {
        entity.spellings = [...(entity.spellings ?? []), v];
      }
    }
    return entity.placeholder;
  };

  const outTexts = pieces.map((piece) => {
    // Local placeholder -> entity, from this piece's entity list.
    const localEntity = new Map<string, Entity>();
    for (const e of piece.entities) localEntity.set(e.placeholder, e);
    // Rewrite every placeholder occurrence in the piece's scrubbed text.
    return piece.scrubbed.replace(placeholderRe, (match, type: string) => {
      const info = localEntity.get(match);
      // A placeholder with no matching entity (shouldn't happen) is left as-is,
      // but never leaks a value - it's already a placeholder.
      if (!info) return match;
      return globalFor(info.type ?? type, info);
    });
  });

  return { scrubbed: outTexts.join(""), entities };
}

/**
 * Scrub a possibly-large text. Small inputs go through a single /scrub; large
 * ones are split and scrubbed in bounded-parallel, then merged value-aware.
 * Fail-closed: any piece failing rejects the whole call. Metadata is summarized
 * (fallback_mode = OR of pieces, so a degraded piece still surfaces honestly).
 */
export async function scrubLarge(
  text: string,
  options?: ScrubOptions,
  /** Called after each finished piece with (done, total). Why it exists: the
   *  document INDEXING has a progress bar, and "der verdammte Kern dieses
   *  Service" - the scrub - must not sit behind a static label for up to a
   *  minute on a 200k attachment. total is 1 for the single-call path so
   *  callers need no size-based special case. */
  onProgress?: (done: number, total: number) => void,
  /** Surfaces a stalled piece to the UI - see scrubPieceWithRetry. */
  onRetry?: ScrubRetryReporter,
): Promise<Pick<ScrubResult, "scrubbed" | "entities"> & { fallbackMode: boolean }> {
  if (text.length <= SCRUB_SPLIT_THRESHOLD) {
    const r = await scrubPieceWithRetry(text, options, SCRUB_PIECE_ATTEMPTS, onRetry);
    onProgress?.(1, 1);
    return { scrubbed: r.scrubbed, entities: r.entities, fallbackMode: r.metadata.fallback_mode };
  }
  const pieces = splitForScrub(text, SCRUB_PIECE_CHARS);
  let done = 0;
  const results = await mapLimit(pieces, SCRUB_CONCURRENCY, async (piece) => {
    const r = await scrubPieceWithRetry(piece, options, SCRUB_PIECE_ATTEMPTS, onRetry);
    onProgress?.(++done, pieces.length);
    return r;
  });
  const merged = mergeScrubPieces(results);
  const fallbackMode = results.some((r) => r.metadata.fallback_mode);
  return { ...merged, fallbackMode };
}
