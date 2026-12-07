/**
 * A warning's fingerprint and its Solana record.
 *
 * The fingerprint is the SHA-256 of the warning's canonical JSON (keys sorted).
 * The memo written on Solana is `avoid-sentinel:v1:<mint>:<fingerprint>`, so
 * anyone holding the warning can recompute the fingerprint and find the
 * transaction, proving the warning existed at that block's time.
 */
import { createHash } from "node:crypto";
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, sendAndConfirmTransaction } from "@solana/web3.js";
import type { Brief } from "./brief.js";

export const MEMO_PROGRAM_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
export const MEMO_PREFIX = "avoid-sentinel:v1";

export interface Warning {
  version: 1;
  mint: string;
  symbol: string | null;
  issuedAt: string;
  reasons: string[];
  signals: { key: string; value: number | null; threshold: number | null; direction: string | null }[];
  receipts: { id: string; url: string; fetchedAt: string; bodySha256: string }[];
  /** The warning model's reading at the time (display only; it did not trigger the warning). Absent before 7 Dec 2026 or when not scored. */
  model?: { name: string; sha256: string; day: string; inputs: Record<string, number | null>; percent: number };
}

/** The warning for a brief: only the rules named in `rules` (the fresh ones after the quiet period), or all of them. */
export function warningFromBrief(b: Brief, rules?: string[]): Warning {
  const pick = rules ? new Set(rules) : null;
  const items = b.reasonItems.filter((r) => !pick || pick.has(r.rule));
  return {
    version: 1,
    mint: b.token.mint,
    symbol: b.token.symbol,
    issuedAt: b.asOf,
    reasons: items.map((r) => r.text),
    signals: b.signals.filter((s) => s.fired && (!pick || pick.has(s.key))).map((s) => ({ key: s.key, value: s.value, threshold: s.threshold?.threshold ?? null, direction: s.threshold?.direction ?? null })),
    receipts: b.receipts.map((r) => ({ id: r.id, url: r.url, fetchedAt: r.fetchedAt, bodySha256: r.bodySha256 })),
    ...(b.model && b.model.percent !== null ? { model: { name: b.model.name, sha256: b.model.sha256, day: b.model.day, inputs: { ...b.model.inputs }, percent: b.model.percent } } : {}),
  };
}

/** JSON with object keys sorted at every level, so the same warning always hashes the same. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().filter((k) => (v as any)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJson((v as any)[k])}`).join(",")}}`;
  return JSON.stringify(v);
}

export function fingerprint(w: Warning): string {
  return createHash("sha256").update(canonicalJson(w)).digest("hex");
}

export function memoText(w: Warning): string {
  return `${MEMO_PREFIX}:${w.mint}:${fingerprint(w)}`;
}

export function parseMemo(text: string): { mint: string; fingerprint: string } | null {
  const m = text.match(/avoid-sentinel:v1:([1-9A-HJ-NP-Za-km-z]{32,44}):([0-9a-f]{64})/);
  return m ? { mint: m[1]!, fingerprint: m[2]! } : null;
}

/** Secret as a JSON array of 64 numbers (the Solana CLI keypair format). */
export function keypairFromSecret(secret: string): Keypair {
  const bytes = JSON.parse(secret);
  if (!Array.isArray(bytes) || bytes.length !== 64) throw new Error("SENTINEL_WALLET_SECRET must be a JSON array of 64 numbers");
  return Keypair.fromSecretKey(Uint8Array.from(bytes));
}

export interface Recorded { signature: string; cluster: string; explorerUrl: string; memo: string }

export async function recordOnSolana(w: Warning, opts: { rpcUrl: string; cluster: string; payer: Keypair }): Promise<Recorded> {
  const memo = memoText(w);
  const connection = new Connection(opts.rpcUrl, "confirmed");
  const ix = new TransactionInstruction({ programId: MEMO_PROGRAM_ID, keys: [{ pubkey: opts.payer.publicKey, isSigner: true, isWritable: false }], data: Buffer.from(memo, "utf8") });
  const signature = await sendAndConfirmTransaction(connection, new Transaction().add(ix), [opts.payer]);
  return { signature, cluster: opts.cluster, memo, explorerUrl: `https://explorer.solana.com/tx/${signature}${opts.cluster === "mainnet-beta" ? "" : `?cluster=${opts.cluster}`}` };
}

/** Read a transaction back and check its memo matches the warning. */
export async function verifyOnSolana(w: Warning, signature: string, rpcUrl: string): Promise<{ ok: boolean; blockTime: string | null; memo: string | null }> {
  const connection = new Connection(rpcUrl, "confirmed");
  const tx = await connection.getTransaction(signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
  const logs = tx?.meta?.logMessages ?? [];
  const memoLog = logs.find((l) => l.includes(MEMO_PREFIX)) ?? null;
  const found = memoLog ? parseMemo(memoLog) : null;
  return { ok: !!found && found.mint === w.mint && found.fingerprint === fingerprint(w), blockTime: tx?.blockTime ? new Date(tx.blockTime * 1000).toISOString() : null, memo: memoLog };
}
