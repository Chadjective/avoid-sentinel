import { createHash } from "node:crypto";

export type Source = "coingecko" | "avoid" | "repeat_winners";

/**
 * Where a piece of data came from: the request (never including a key), when
 * it was fetched, and a fingerprint of the exact response. Every number the
 * products show carries one of these.
 */
export interface Receipt {
  id: string;
  source: Source;
  endpoint: string;
  url: string;
  fetchedAt: string;
  bodySha256: string;
  fromCache: boolean;
}

export interface Sourced<T> {
  data: T;
  receipt: Receipt;
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function makeReceipt(args: Omit<Receipt, "id" | "fromCache"> & { fromCache?: boolean }): Receipt {
  const id = sha256(`${args.url}|${args.fetchedAt}|${args.bodySha256}`).slice(0, 12);
  return { ...args, id, fromCache: args.fromCache ?? false };
}

/** A single figure with the receipt and the location in the response it was read from. */
export interface Fact<V = number | string | boolean | null> {
  key: string;
  label: string;
  value: V;
  unit?: string;
  receipt: Receipt;
  /** Path inside the response body, e.g. ["data","attributes","holders","count"]. */
  path?: (string | number)[];
}

/** Read a value from a parsed JSON body by path; undefined if any step is missing. */
export function resolvePath(body: unknown, path: (string | number)[]): unknown {
  let cur: unknown = body;
  for (const step of path) {
    if (cur === null || cur === undefined) return undefined;
    if (typeof step === "number") {
      if (!Array.isArray(cur)) return undefined;
      cur = cur.at(step);
    } else {
      if (typeof cur !== "object") return undefined;
      cur = (cur as Record<string, unknown>)[step];
    }
  }
  return cur;
}
