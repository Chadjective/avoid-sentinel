/**
 * Pre-registration of future warning models.
 *
 * A model is a JSON file with at least a `name` (lowercase letters, digits,
 * `.`, `_`, `-`; up to 48 characters). Its hash is the SHA-256 of the file's
 * canonical JSON (keys sorted, no whitespace), and it is recorded on Solana
 * with SPL Memo as
 *
 *   avoid-sentinel-model:v1:<name>:<sha256>
 *
 * The canonical file is kept in the data directory (models/<name>-<sha256>.json,
 * served at /api/models/<sha256>). The scorecard lists every registered model with
 * the time its record was confirmed, and a model is scored only on warnings
 * issued after that time.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MemoStore, recordOnce, type MemoChain, type RecordResult } from "./memoOnce.js";
import { canonicalJson, sha256Hex } from "./scorecard.js";

export const MODEL_PREFIX = "avoid-sentinel-model:v1";
export const MODEL_NAME = /^[a-z0-9][a-z0-9._-]{0,47}$/;

export interface ModelEntry {
  name: string;
  sha256: string;
  memo: string;
  /** When the record was confirmed on Solana; null while not recorded (not registered yet). */
  registeredAt: string | null;
  signature: string | null;
  explorerUrl: string | null;
}

export const modelMemo = (name: string, hash: string) => `${MODEL_PREFIX}:${name}:${hash}`;
export function parseModelMemo(text: string): { name: string; sha256: string } | null {
  const m = text.match(/avoid-sentinel-model:v1:([a-z0-9][a-z0-9._-]{0,47}):([0-9a-f]{64})/);
  return m ? { name: m[1]!, sha256: m[2]! } : null;
}

/** Name, canonical text and hash of a model file's contents. Throws on a bad file. */
export function prepareModel(raw: string): { name: string; text: string; sha256: string } {
  let v: any;
  try { v = JSON.parse(raw); } catch { throw new Error("The model file is not valid JSON."); }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("The model file must be a JSON object.");
  if (typeof v.name !== "string" || !MODEL_NAME.test(v.name)) throw new Error("The model needs a \"name\": lowercase letters, digits, '.', '_' or '-', up to 48 characters.");
  const text = canonicalJson(v);
  return { name: v.name, text, sha256: sha256Hex(text) };
}

export class ModelRegistry {
  readonly dir: string;
  readonly records: MemoStore;
  constructor(dataDir: string) {
    this.dir = join(dataDir, "models");
    this.records = new MemoStore(join(dataDir, "model-records.json"));
  }
  /** The canonical model file for a hash, exactly as hashed. */
  text(sha256: string): string | null {
    if (!/^[0-9a-f]{64}$/.test(sha256)) return null;
    const rec = this.records.list().find((r) => r.sha256 === sha256);
    if (!rec) return null;
    const f = join(this.dir, `${rec.key.split(":")[1]}-${sha256}.json`);
    return existsSync(f) ? readFileSync(f, "utf8") : null;
  }
  list(): ModelEntry[] {
    return this.records.list()
      .map((r) => ({ name: r.key.split(":")[1]!, sha256: r.sha256, memo: r.memo, registeredAt: r.signature ? r.recordedAt : null, signature: r.signature, explorerUrl: r.explorerUrl }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.sha256 < b.sha256 ? -1 : 1));
  }
}

/** Store the model file and record its hash once (key `model:<name>:<sha256>`). */
export async function registerModel(args: { raw: string; dataDir: string; chain: MemoChain | null; now?: () => Date }): Promise<{ name: string; sha256: string; memo: string; result: RecordResult }> {
  const m = prepareModel(args.raw);
  const reg = new ModelRegistry(args.dataDir);
  mkdirSync(reg.dir, { recursive: true });
  const file = join(reg.dir, `${m.name}-${m.sha256}.json`);
  if (!existsSync(file)) { writeFileSync(file + ".tmp", m.text); renameSync(file + ".tmp", file); }
  const memo = modelMemo(m.name, m.sha256);
  const result = await recordOnce({ store: reg.records, key: `model:${m.name}:${m.sha256}`, sha256: m.sha256, memo, chain: args.chain, now: args.now });
  return { name: m.name, sha256: m.sha256, memo, result };
}
