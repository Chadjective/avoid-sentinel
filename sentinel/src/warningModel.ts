/**
 * Sentinel warning model (by Daniel, 7 Dec 2026): one chance of collapse 7 to 21 days
 * ahead, from three inputs: price against SOL over 14 days, distance below the peak so
 * far, and the token's age. 150 small decision trees in data/sentinel-warning-model.json.
 *
 * Display only: it never triggers a warning; the measured rules still decide that.
 * It is shown only once its pre-registration (avoid-sentinel-model:v1:<name>:<sha256>)
 * is confirmed on Solana, so the model in use is provably the one fixed beforehand.
 *
 * scoreWarningModel is Daniel's reference scorer, unchanged. modelRisk follows his guide,
 * with two more guards: tokens CoinGecko does not list as coins are "not applicable"
 * (their on-chain history does not give the same age), and a token that has already
 * collapsed at any time is "already collapsed" (Sentinel's rule since 6 Dec 2026).
 */
import { readFileSync } from "node:fs";
import { addDays } from "../../engine/src/dates.js";
import type { DailySeries } from "../../engine/src/series.js";
import { MEASURES, collapsedBy } from "./signals.js";
import { prepareModel } from "./models.js";

// ---- Daniel's reference scorer (scoreWarningModel.ts), unchanged ----
type SplitNode = { f: number; t: number; l: number; r: number };
type LeafNode = { v: number };
type TreeNode = SplitNode | LeafNode;

export type WarningModel = {
  features: { name: string; clip: [number, number]; fillMissing: number }[];
  trees: TreeNode[][];
  cutoff: number;
};

export function scoreWarningModel(
  model: WarningModel,
  values: Record<string, number | null | undefined>,
): { probability: number; warn: boolean } {
  // 1. Fill missing values, then clip
  const x = model.features.map((feat) => {
    let v = values[feat.name];
    if (v === null || v === undefined || Number.isNaN(v)) v = feat.fillMissing;
    return Math.min(Math.max(v, feat.clip[0]), feat.clip[1]);
  });

  // 2-3. Walk every tree and add up the leaf values
  let raw = 0;
  for (const nodes of model.trees) {
    let i = 0;
    while (!("v" in nodes[i]!)) {
      const node = nodes[i] as SplitNode;
      i = x[node.f]! <= node.t ? node.l : node.r;
    }
    raw += (nodes[i] as LeafNode).v;
  }

  // 4-5. Probability and warning
  const probability = 1 / (1 + Math.exp(-raw));
  return { probability, warn: probability >= model.cutoff };
}
// ---- end of Daniel's scorer ----

export interface LoadedModel { model: WarningModel & { name: string; version: number; asOf: string; heldOut: any; limits: string[] }; name: string; sha256: string; raw: string }

/** Load and check the model file: every tree must be well formed (children after parents, so no loops). */
export function loadWarningModel(path: string): LoadedModel {
  const raw = readFileSync(path, "utf8");
  const { name, sha256 } = prepareModel(raw);
  const model = JSON.parse(raw);
  if (!Array.isArray(model.features) || model.features.length !== 3 || !Array.isArray(model.trees) || typeof model.cutoff !== "number") throw new Error("model file: unexpected shape");
  for (const t of model.trees) {
    if (!Array.isArray(t) || !t.length) throw new Error("model file: empty tree");
    t.forEach((n: any, i: number) => {
      if ("v" in n) { if (!Number.isFinite(n.v)) throw new Error("model file: bad leaf"); return; }
      if (![0, 1, 2].includes(n.f) || !Number.isFinite(n.t) || !(n.l > i && n.l < t.length) || !(n.r > i && n.r < t.length)) throw new Error("model file: bad split");
    });
  }
  return { model, name, sha256, raw };
}

export interface ModelInputs { price_vs_sol_14d: number | null; from_peak_so_far: number | null; age_days: number | null }
export type ModelStatus = "warn" | "clear" | "already collapsed" | "too new" | "not available" | "not applicable";
export interface ModelResult {
  name: string; version: number; sha256: string; registeredAt: string | null; explorerUrl: string | null;
  status: ModelStatus; percent: number | null; probability: number | null; cutoffPercent: number;
  /** The last full UTC day the inputs were measured on. */
  day: string; inputs: ModelInputs; note: string;
}

/** Inputs as in training: complete UTC daily closes, so measured on the last full day. */
export function modelInputs(price: DailySeries, sol: DailySeries, today: string): { day: string; inputs: ModelInputs } {
  const day = addDays(today, -1);
  const i = { price, sol, volume: null, holders: null, today: day };
  const first = [...price.keys()].sort()[0];
  const round = (v: number | null) => (v === null ? null : Math.round(v * 1e6) / 1e6);
  return {
    day,
    inputs: {
      price_vs_sol_14d: round(MEASURES.price_vs_sol_14d!.compute(i).value),
      from_peak_so_far: round(MEASURES.from_peak_so_far!.compute(i).value),
      age_days: first && first <= day ? Math.round((Date.parse(day) - Date.parse(first)) / 86_400_000) : null,
    },
  };
}

/** Daniel's guards, then the score. */
export function modelRisk(model: WarningModel, inputs: ModelInputs, opts: { listed: boolean; everCollapsed: boolean }): { status: ModelStatus; probability: number | null } {
  if (!opts.listed) return { status: "not applicable", probability: null };
  const peak = inputs.from_peak_so_far, age = inputs.age_days;
  if (peak === null || age === null) return { status: "not available", probability: null };
  if (peak < -1 || peak > 0) return { status: "not available", probability: null };
  if (opts.everCollapsed || peak <= -0.9) return { status: "already collapsed", probability: null };
  if (age < 14) return { status: "too new", probability: null };
  const { probability, warn } = scoreWarningModel(model, inputs as unknown as Record<string, number | null>);
  return { status: warn ? "warn" : "clear", probability };
}

const NOTES: Record<ModelStatus, string> = {
  warn: "",
  clear: "",
  "already collapsed": "Not scored: the token has already collapsed (fallen to 10% of its highest daily price or less).",
  "too new": "Not scored: under 14 days of daily prices; the model has no training data that young.",
  "not available": "Not scored: not enough daily price history to measure the inputs.",
  "not applicable": "Not scored: the model was trained on tokens CoinGecko lists as coins, and its age input needs that full daily history. This token has on-chain data only.",
};

export function scoreForBrief(m: LoadedModel, reg: { registeredAt: string | null; explorerUrl: string | null }, hist: { price: DailySeries; sol: DailySeries; source: string }, today: string): ModelResult {
  const { day, inputs } = modelInputs(hist.price, hist.sol, today);
  const listed = hist.source === "coingecko_market_chart";
  const r = modelRisk(m.model, inputs, { listed, everCollapsed: collapsedBy(hist.price, day) !== null });
  const percent = r.probability === null ? null : Math.round(r.probability * 100);
  const desc = `${inputs.age_days} days old, ${Math.round(-(inputs.from_peak_so_far ?? 0) * 100)}% below its peak, ${inputs.price_vs_sol_14d === null ? "no 14-day comparison with SOL" : `${Math.abs(Math.round(inputs.price_vs_sol_14d * 100))} points ${inputs.price_vs_sol_14d < 0 ? "behind" : "ahead of"} SOL over 14 days`}`;
  const note = percent === null ? NOTES[r.status] : `In testing, about ${percent} in 100 tokens that looked like this (${desc}) collapsed to 10% of their peak 7 to 21 days later. Across all tokens it was about 12 in 100. It can run low when the whole market is falling. Shown for information: it does not trigger warnings.`;
  return { name: m.name, version: m.model.version, sha256: m.sha256, registeredAt: reg.registeredAt, explorerUrl: reg.explorerUrl, status: r.status, percent, probability: r.probability, cutoffPercent: Math.round(m.model.cutoff * 1000) / 10, day, inputs, note };
}
