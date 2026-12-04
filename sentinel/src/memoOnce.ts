/**
 * Record a memo on Solana at most once per key (a date, a model), across restarts.
 *
 * Pattern from Repeat Winners' fingerprint.ts: the transaction is signed first and
 * its signature (known before anything is sent) is saved to disk, then it is sent.
 * After a restart a saved signature is looked up on chain; a new transaction is
 * sent only when the old one can no longer land (its blockhash has expired) and
 * it is not on chain. So one key never gets two records.
 *
 * Used for the daily scorecard (`avoid-sentinel-scorecard:v1:<date>:<sha256>`)
 * and for model pre-registration (`avoid-sentinel-model:v1:<name>:<sha256>`).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Connection, type Keypair, Transaction, TransactionInstruction } from "@solana/web3.js";
import { MEMO_PROGRAM_ID } from "./record.js";

export interface MemoRecord {
  key: string;
  sha256: string;
  memo: string;
  computedAt: string;
  /** Null until a transaction is confirmed. */
  signature: string | null;
  cluster: string | null;
  explorerUrl: string | null;
  /** When this server saw the transaction confirmed (the block is at or before this time). */
  recordedAt: string | null;
  /** A sent transaction not yet confirmed; looked up on chain before anything else is sent. */
  pending: { signature: string; lastValidBlockHeight: number; sentAt: string } | null;
  note: string | null;
}

export class MemoStore {
  constructor(readonly file: string) {}
  list(): MemoRecord[] {
    if (!existsSync(this.file)) return [];
    try {
      const v = JSON.parse(readFileSync(this.file, "utf8"));
      return Array.isArray(v?.records) ? v.records : [];
    } catch {
      return [];
    }
  }
  get(key: string): MemoRecord | undefined {
    return this.list().find((r) => r.key === key);
  }
  put(rec: MemoRecord) {
    const all = this.list().filter((r) => r.key !== rec.key);
    all.push(rec);
    all.sort((a, b) => (a.key < b.key ? 1 : -1));
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = this.file + ".tmp";
    writeFileSync(tmp, JSON.stringify({ version: 1, records: all }, null, 1));
    renameSync(tmp, this.file);
  }
}

/** What the recorder needs from Solana; tests pass a fake. */
export interface MemoChain {
  cluster: string;
  /** Sign a memo transaction. The signature is known before anything is sent. */
  prepare(memo: string): Promise<{ signature: string; lastValidBlockHeight: number; send: () => Promise<void> }>;
  /** "confirmed" when on chain, "expired" when it can no longer land, else "unknown". */
  status(signature: string, lastValidBlockHeight: number): Promise<"confirmed" | "expired" | "unknown">;
}

export function explorerUrl(signature: string, cluster: string): string {
  return `https://explorer.solana.com/tx/${signature}${cluster === "mainnet-beta" ? "" : `?cluster=${cluster}`}`;
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function base58(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = "";
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; out = "1" + out; }
  return out;
}

export function solanaChain(opts: { rpcUrl: string; cluster: string; payer: Keypair }): MemoChain {
  const connection = new Connection(opts.rpcUrl, "confirmed");
  return {
    cluster: opts.cluster,
    async prepare(memo) {
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
      const ix = new TransactionInstruction({ programId: MEMO_PROGRAM_ID, keys: [{ pubkey: opts.payer.publicKey, isSigner: true, isWritable: false }], data: Buffer.from(memo, "utf8") });
      const tx = new Transaction({ feePayer: opts.payer.publicKey, blockhash, lastValidBlockHeight }).add(ix);
      tx.sign(opts.payer);
      const signature = base58(tx.signature!);
      const raw = tx.serialize();
      return {
        signature,
        lastValidBlockHeight,
        send: async () => {
          await connection.sendRawTransaction(raw, { skipPreflight: false, preflightCommitment: "confirmed" });
          await connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
        },
      };
    },
    async status(signature, lastValidBlockHeight) {
      const s = (await connection.getSignatureStatuses([signature], { searchTransactionHistory: true })).value[0];
      if (s && !s.err && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) return "confirmed";
      const height = await connection.getBlockHeight("confirmed");
      return !s && height > lastValidBlockHeight ? "expired" : "unknown";
    },
  };
}

export interface RecordResult {
  record: MemoRecord;
  /** computed only (no chain), already recorded, sent now, confirmed an earlier send, still waiting, or failed (left pending). */
  action: "computed" | "already_recorded" | "recorded" | "confirmed_pending" | "waiting" | "failed";
  error?: string;
}

/**
 * Make sure `key` has a record. The first sha256 saved for a key is the one
 * recorded; a later call with a different hash for the same key does not
 * replace it. With no chain, the hash is saved and nothing is sent.
 */
export async function recordOnce(args: { store: MemoStore; key: string; sha256: string; memo: string; chain: MemoChain | null; now?: () => Date }): Promise<RecordResult> {
  const now = args.now ?? (() => new Date());
  let rec = args.store.get(args.key);
  if (!rec) {
    rec = {
      key: args.key, sha256: args.sha256, memo: args.memo, computedAt: now().toISOString(),
      signature: null, cluster: null, explorerUrl: null, recordedAt: null, pending: null,
      note: args.chain ? null : "No recording wallet is set on this server.",
    };
    args.store.put(rec);
  }
  if (rec.signature) return { record: rec, action: "already_recorded" };
  const chain = args.chain;
  if (!chain) return { record: rec, action: "computed" };

  if (rec.pending) {
    const st = await chain.status(rec.pending.signature, rec.pending.lastValidBlockHeight);
    if (st === "confirmed") {
      rec = { ...rec, signature: rec.pending.signature, cluster: chain.cluster, explorerUrl: explorerUrl(rec.pending.signature, chain.cluster), recordedAt: now().toISOString(), pending: null, note: null };
      args.store.put(rec);
      return { record: rec, action: "confirmed_pending" };
    }
    if (st === "unknown") return { record: rec, action: "waiting" };
    // Expired and not on chain: it can never land, so sending again cannot make a second record.
  }

  const p = await chain.prepare(rec.memo);
  rec = { ...rec, pending: { signature: p.signature, lastValidBlockHeight: p.lastValidBlockHeight, sentAt: now().toISOString() }, note: null };
  args.store.put(rec);
  try {
    await p.send();
  } catch (e) {
    // Left pending: the next attempt looks it up on chain before trying again.
    // RPC URLs can carry an API key, so they never appear in the error.
    return { record: rec, action: "failed", error: (e instanceof Error ? e.message : String(e)).replace(/https?:\/\/\S+/g, "<rpc>").slice(0, 200) };
  }
  rec = { ...rec, signature: p.signature, cluster: chain.cluster, explorerUrl: explorerUrl(p.signature, chain.cluster), recordedAt: now().toISOString(), pending: null };
  args.store.put(rec);
  return { record: rec, action: "recorded" };
}
