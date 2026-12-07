import { describe, expect, it } from "vitest";
import { addDays } from "../../engine/src/dates.js";
import { loadWarningModel, modelRisk, scoreForBrief, scoreWarningModel } from "../src/warningModel.js";

const loaded = loadWarningModel(new URL("../../data/sentinel-warning-model.json", import.meta.url).pathname);
const m = loaded.model;

function series(start: string, values: number[]): Map<string, number> {
  return new Map(values.map((v, i) => [addDays(start, i), v]));
}

describe("Daniel's warning model", () => {
  it("matches the fixed test values from Daniel's guide", () => {
    expect(scoreWarningModel(m, { price_vs_sol_14d: -0.4, from_peak_so_far: -0.9, age_days: 20 }).probability).toBeCloseTo(0.2866, 4);
    expect(scoreWarningModel(m, { price_vs_sol_14d: 0.1, from_peak_so_far: -0.1, age_days: 600 }).probability).toBeCloseTo(0.0214, 4);
    expect(scoreWarningModel(m, {}).probability).toBeCloseTo(0.055, 4);
  });

  it("uses the 12.25% cutoff and a stable fingerprint", () => {
    expect(m.cutoff).toBeCloseTo(0.1225, 4);
    expect(loaded.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(loadWarningModel(new URL("../../data/sentinel-warning-model.json", import.meta.url).pathname).sha256).toBe(loaded.sha256);
  });

  it("applies the guards before scoring", () => {
    const ok = { price_vs_sol_14d: -0.2, from_peak_so_far: -0.5, age_days: 60 };
    expect(modelRisk(m, ok, { listed: false, everCollapsed: false }).status).toBe("not applicable");
    expect(modelRisk(m, ok, { listed: true, everCollapsed: true }).status).toBe("already collapsed");
    expect(modelRisk(m, { ...ok, from_peak_so_far: -0.95 }, { listed: true, everCollapsed: false }).status).toBe("already collapsed");
    expect(modelRisk(m, { ...ok, age_days: 10 }, { listed: true, everCollapsed: false }).status).toBe("too new");
    expect(modelRisk(m, { ...ok, age_days: null }, { listed: true, everCollapsed: false }).status).toBe("not available");
    const r = modelRisk(m, ok, { listed: true, everCollapsed: false });
    expect(["warn", "clear"]).toContain(r.status);
    expect(r.probability).toBeGreaterThan(0);
  });

  it("scores a brief from the last full day of the price history", () => {
    const days = 60;
    const price = series("2026-10-01", Array.from({ length: days }, (_, i) => (i < 30 ? 1 + i * 0.1 : 4 - (i - 30) * 0.08)));
    const sol = series("2026-10-01", Array.from({ length: days }, () => 200));
    const today = addDays("2026-10-01", days);
    const reg = { registeredAt: "2026-12-07T00:00:00Z", explorerUrl: "https://solscan.io/tx/x" };
    const r = scoreForBrief(loaded, reg, { price, sol, source: "coingecko_market_chart" }, today);
    expect(r.day).toBe(addDays(today, -1));
    expect(r.inputs.age_days).toBe(days - 1);
    expect(r.inputs.from_peak_so_far!).toBeLessThan(0);
    expect(r.percent).not.toBeNull();
    expect(r.note).toContain("does not trigger warnings");
    const onchain = scoreForBrief(loaded, reg, { price, sol, source: "geckoterminal_ohlcv" }, today);
    expect(onchain.status).toBe("not applicable");
    expect(onchain.percent).toBeNull();
  });
});
