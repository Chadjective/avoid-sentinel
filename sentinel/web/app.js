// AVOID Sentinel web client. No framework, no build step.
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const WATCH_KEY = "sentinel.watchlist.v1";
const REPEAT_WINNERS = "https://repeat-winners-production.up.railway.app/#/wallet/";
const MINUS = "−";

// ---------- formatting ----------
function fmtNumber(v, unit) {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v !== "number") return esc(v);
  if (String(unit).toLowerCase() === "usd") return usd(v);
  if (unit === "%" || unit === "pct") return v.toFixed(1) + "%";
  return v.toLocaleString("en-US", { maximumFractionDigits: 2 });
}
function usd(v) {
  if (v === null || v === undefined) return "—";
  const a = Math.abs(v), s = v < 0 ? MINUS : "";
  if (a >= 1e9) return s + "$" + (a / 1e9).toFixed(2) + "B";
  if (a >= 1e6) return s + "$" + (a / 1e6).toFixed(2) + "M";
  if (a >= 1e3) return s + "$" + (a / 1e3).toFixed(1) + "K";
  if (a >= 1) return s + "$" + a.toFixed(2);
  return s + "$" + a.toPrecision(3);
}
/** Fraction as a signed percentage with a real minus sign. */
const pct = (x, d) => {
  if (x === null || x === undefined) return "—";
  const v = x * 100;
  const s = Math.abs(v).toFixed(d ?? (Math.abs(v) < 10 ? 1 : 0));
  return (Number(s) === 0 ? "" : v < 0 ? MINUS : "+") + s + "%";
};
/** Decimals so that value and threshold never print as the same figure. */
const sep = (a, b) => { for (let d = 1; d < 4; d++) if ((a * 100).toFixed(d) !== (b * 100).toFixed(d)) return d; return 4; };
const when = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const short = (a) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const verdict = (d) => ({ warning: `<span class="av-tag critical">Warning</span>`, brief: `<span class="av-tag caution">Risks noted</span>`, quiet: `<span class="av-tag ok">Nothing flagged</span>` }[d] ?? "");

async function api(path) {
  const r = await fetch(path);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || `Request failed (${r.status})`);
  return body;
}

// ---------- brief rendering ----------
function renderBrief(b, { compact = false } = {}) {
  const idx = new Map(b.receipts.map((r, i) => [r.id, i + 1]));
  const key = b.token.mint.slice(0, 6);
  const ref = (r) => (r && idx.has(r.id) ? `<sup class="rc"><a href="#rc-${key}-${idx.get(r.id)}" data-receipt>[${idx.get(r.id)}]</a></sup>` : "");
  const name = b.token.name ? `${esc(b.token.name)}${b.token.symbol ? ` <span class="muted">${esc(b.token.symbol)}</span>` : ""}` : "Unknown token";

  let h = `<article class="av-card"><div class="token-head"><h2>${name}</h2>${verdict(b.decision)}</div>`;
  h += `<div class="addr">${esc(b.token.mint)} · checked ${when(b.asOf)}</div>`;
  if (b.reasons.length) h += `<div class="av-callout critical"><p class="av-label">What changed</p><ul>${b.reasons.map((r) => `<li>${esc(r)}</li>`).join("")}</ul></div>`;
  if (b.risks.length) h += `<div class="av-callout warning"><p class="av-label">Risk flags</p><ul>${b.risks.map((r) => `<li>${esc(r.text)}${ref(r.receipt)}</li>`).join("")}</ul></div>`;
  const watch = b.changes?.watch ?? [];
  const rw = b.repeatWinners;
  const rwWatch = rw?.available ? rw.watch : [];
  const allWatch = [...watch, ...rwWatch];
  if (allWatch.length) h += `<div class="av-callout"><p class="av-label">Watch · not measured by the study</p><ul>${allWatch.map((w) => `<li>${w.link ? `<b>${esc(w.label)}:</b> ` : ""}${esc(w.text)}${w.receipts.map(ref).join("")}${w.link ? ` <a href="${esc(w.link)}" rel="noopener">Repeat Winners →</a>` : ""}</li>`).join("")}</ul></div>`;
  if (compact) return h + `<p class="small"><a href="#/?mint=${esc(b.token.mint)}">Full brief with receipts →</a></p></article>`;

  if (b.facts.length) {
    h += `<p class="av-label">Facts</p><div class="av-table-wrap"><table class="av-table"><tbody>`;
    for (const f of b.facts) h += `<tr><td>${esc(f.label)}</td><td class="num">${fmtNumber(f.value, f.unit)}${ref(f.receipt)}</td></tr>`;
    h += `</tbody></table></div>`;
  }

  h += `<p class="av-label">Since Sentinel last looked</p>`;
  if (b.changes) {
    h += `<p class="faint">Compared with ${when(b.changes.since)}. For information: these changes do not raise a warning by themselves.</p>`;
    if (b.changes.changes.length) h += `<div class="av-table-wrap"><table class="av-table"><tbody>${b.changes.changes.map((c) => `<tr><td>${esc(c.label)}</td><td class="num">${esc(c.text.replace(/^[^:]+: /, ""))}${c.receipts.map(ref).join("")}</td></tr>`).join("")}</tbody></table></div>`;
    if (b.changes.note) h += `<p class="faint">${esc(b.changes.note)}</p>`;
    if (watch.length) h += `<div class="av-rows compact">${watch.map((w) => `<div class="av-row caution"><span class="av-tag neutral">Not measured by the study</span><span class="grow"><b>${esc(w.label)}</b> · Sentinel's own cut-off: ${esc(w.cutoff)}</span></div>`).join("")}</div>`;
  } else {
    h += `<p class="faint">Nothing to compare yet: Sentinel has not looked at this token in the past 1 to 24 hours. The next look will show what moved.</p>`;
  }

  if (b.signals.length) {
    h += `<p class="av-label">Measured warning signs</p><div class="av-table-wrap"><table class="av-table"><thead><tr><th>Sign</th><th class="num">Now</th><th class="num">Study threshold</th><th class="num">Caught before collapse</th><th class="num">Fired on survivors</th></tr></thead><tbody>`;
    for (const s of b.signals) {
      const t = s.threshold;
      const d = t && s.value !== null ? sep(s.value, t.threshold) : undefined;
      const span = s.window ? `<div class="muted">${esc(s.window.from)} to ${esc(s.window.to)}</div>` : "";
      h += `<tr class="${s.fired ? "sig-fired" : ""}"><td>${esc(s.label)}${s.note ? `<div class="muted">${esc(s.note)}</div>` : s.value === null ? `<div class="muted">Not enough data in this window to measure</div>` : span}</td>`;
      h += `<td class="num">${pct(s.value, d)}${s.receipts.map(ref).join("")}</td>`;
      h += `<td class="num">${t ? (t.direction === "below" ? "≤ " : "≥ ") + pct(t.threshold, d) : "—"}</td>`;
      h += `<td class="num">${t ? Math.round(t.hitRate * 100) + "%" : "—"}</td><td class="num">${t ? Math.round(t.falseAlarmRate * 100) + "%" : "—"}</td></tr>`;
    }
    h += `</tbody></table></div><p class="faint">● = fired now. Rates come from Long Tail Ledger's study of past Solana meme tokens. "Fired on survivors" counts only tokens that never collapsed; on held-out data that also includes tokens that collapse later, the peak sign fired on about 29% of non-collapse windows (Daniel's test, 7 Dec 2026).</p>`;
  }
  if (b.model) {
    const m = b.model;
    h += `<p class="av-label">Model risk estimate</p><div class="av-callout ${m.status === "warn" ? "warning" : "info"}">`;
    h += m.percent !== null ? `<p class="sc-sentence"><b>${m.percent}%</b> chance of collapse 7 to 21 days from now${m.status === "warn" ? ` <span class="av-tag caution">above the model's ${m.cutoffPercent}% line</span>` : ""}</p>` : `<p><b>${esc(m.status[0].toUpperCase() + m.status.slice(1))}.</b></p>`;
    h += `<p class="faint">${esc(m.note)}</p>`;
    if (m.percent !== null) h += `<p class="faint small">Inputs on the ${esc(m.day)} close: price against SOL over 14 days ${pct(m.inputs.price_vs_sol_14d)}, below peak ${pct(m.inputs.from_peak_so_far)}, age ${m.inputs.age_days} days (from the price history above).</p>`;
    h += `<p class="faint small">Warning model by Daniel: 150 small decision trees over three inputs, tested on tokens and on a later period it never saw. Registered on Solana before use${m.explorerUrl ? ` (<a href="${esc(m.explorerUrl)}" rel="noopener">transaction</a>, <a href="/api/models/${esc(m.sha256)}">model file</a>)` : ""}. <a href="#/about">How it works</a>.</p></div>`;
  }

  h += `<p class="av-label">Largest sellers and buyers</p>`;
  if (b.traders && (b.traders.sellers.length || b.traders.buyers.length)) {
    h += `<p class="faint">The wallets with the most sold and the most bought in this token, as CoinGecko totals them, with CoinGecko's label where it has one. A listing says nothing about who owns a wallet or why it traded.</p>`;
    const table = (title, rows) => rows.length ? `<h3>${title}</h3><div class="av-table-wrap"><table class="av-table"><thead><tr><th>Wallet</th><th>CoinGecko label</th><th class="num">Sold</th><th class="num">Bought</th><th class="num">Realized</th></tr></thead><tbody>${rows.map((t) =>
      `<tr><td class="trader-addr"><a href="${REPEAT_WINNERS}${esc(t.address)}" rel="noopener" title="${esc(t.address)}">${esc(short(t.address))}</a></td><td>${t.label || t.name ? esc(t.label ?? t.name) : `<span class="muted">no label</span>`}${t.type ? ` <span class="muted">· ${esc(t.type)}</span>` : ""}</td><td class="num">${usd(t.soldUsd)}</td><td class="num">${usd(t.boughtUsd)}</td><td class="num">${usd(t.realizedPnlUsd)}${ref(t.receipt)}</td></tr>`).join("")}</tbody></table></div>` : "";
    h += table("Largest sellers", b.traders.sellers) + table("Largest buyers", b.traders.buyers);
    h += `<p class="faint">Wallet links open its record on Repeat Winners.</p>`;
  } else {
    h += `<p class="faint">Not available: CoinGecko returned no trader data for this token.</p>`;
  }

  h += renderRepeatWinners(rw, ref);

  h += `<p class="av-label">AVOID.NET record</p>`;
  if (b.avoid) {
    h += `<p><a href="${esc(b.avoid.url)}" rel="noopener">${esc(b.avoid.url.replace(/^https?:\/\//, ""))}</a>`;
    h += b.avoid.trustScore !== null ? ` · trust score <span class="av-score">${b.avoid.trustScore}<small>/100</small></span>${ref(b.avoid.receipt)}` : "";
    h += `</p>`;
    if (b.avoid.recentEvents.length) h += `<ul>${b.avoid.recentEvents.map((e) => `<li>${esc(e.date)}: ${esc(e.event)}${e.source_url ? ` (<a href="${esc(e.source_url)}" rel="noopener">source</a>)` : ""}</li>`).join("")}</ul>`;
  } else {
    h += `<p class="faint">AVOID.NET has no page for this token.</p>`;
  }
  h += `<details class="receipts"><summary>${b.receipts.length} receipts</summary><ol>`;
  b.receipts.forEach((r, i) => (h += `<li id="rc-${key}-${i + 1}">${esc(r.source)} · ${esc(r.endpoint)} · ${esc(r.fetchedAt)}<br>${esc(r.url.replace(/x_cg_pro_api_key=[^&]+/, "x_cg_pro_api_key=…"))}<br>sha256 ${esc(r.bodySha256)}</li>`));
  h += `</ol></details><p class="faint">Data provided by <a href="https://www.coingecko.com/en/api" rel="noopener">CoinGecko</a>.</p></article>`;
  return h;
}

/** Repeat Winners' view of the token: who holds it or is selling, from the sister product. Watch only. */
function renderRepeatWinners(rw, ref) {
  if (!rw) return "";
  let h = `<p class="av-label">Repeat winners in this token</p>`;
  if (!rw.available) return h + `<p class="faint" title="${esc(rw.reason)}">Repeat Winners not available. <a href="${esc(rw.url)}" rel="noopener">Open Repeat Winners →</a></p>`;
  h += `<p class="faint">Wallets on <a href="${esc(rw.url)}" rel="noopener">Repeat Winners</a>' list (wallets that won on several Solana meme tokens) that hold or recently traded this token. Not measured by the study: shown to watch, never a warning on its own. A listing says nothing about who owns a wallet.</p>`;
  h += `<div class="av-stats rw-stats">` +
    `<div class="av-stat"><div class="num">${rw.matched}${ref(rw.receipt)}</div><div class="cap">hold or traded it${rw.listSize !== null ? ` (of ${rw.listSize.toLocaleString("en-US")})` : ""}</div></div>` +
    `<div class="av-stat"><div class="num">${rw.holding}${ref(rw.receipt)}</div><div class="cap">hold it now</div></div>` +
    `<div class="av-stat"><div class="num">${rw.sellers7d.wallets}<small> of ${rw.checked}</small>${ref(rw.receipt)}</div><div class="cap">sold $10+ more than bought, 7 days</div></div>` +
    `<div class="av-stat"><div class="num">${rw.possibleInsiders}${ref(rw.receipt)}</div><div class="cap">"possible insider" marker</div></div></div>`;
  if (rw.watch.length) h += `<div class="av-rows compact">${rw.watch.map((w) => `<div class="av-row caution"><span class="av-tag neutral">Not measured by the study</span><span class="grow"><b>${esc(w.label)}</b> · cut-off: ${esc(w.cutoff)}</span></div>`).join("")}</div>`;
  if (rw.wallets.length) {
    const net = (v) => (v === null ? `<span class="muted">not read</span>` : Math.abs(v) < 0.01 ? `<span class="muted">even</span>` : `<span class="${v < 0 ? "down" : "up"}">${v < 0 ? "sold " : "bought "}${usd(Math.abs(v))}</span>`);
    h += `<div class="av-table-wrap"><table class="av-table"><thead><tr><th>Wallet</th><th class="num">Holds now</th><th class="num">Net, 7 days</th><th class="num">Net, 24 hours</th></tr></thead><tbody>${rw.wallets.map((w) =>
      `<tr><td class="trader-addr"><a href="${esc(w.url)}" rel="noopener" title="${esc(w.address)}">${esc(short(w.address))}</a>${w.rank !== null ? ` <span class="muted">#${w.rank}</span>` : ""}${w.possibleInsider ? ` <span class="av-tag warning">Possible insider</span>` : ""}</td><td class="num">${w.holdsNow ? usd(w.holdingUsd) : "—"}</td><td class="num">${net(w.net7dUsd)}${w.net7dPartial ? `<span class="muted">*</span>` : ""}</td><td class="num">${net(w.net24hUsd)}${w.receipts.map(ref).join("")}</td></tr>`).join("")}</tbody></table></div>`;
    h += `<p class="faint">Net = bought minus sold in USD, from each wallet's trades as Repeat Winners read them${rw.wallets.some((w) => w.net7dPartial) ? " (* newest 300 trades only)" : ""}. "Possible insider" is Repeat Winners' automatic rule on public on-chain data, not an accusation. ${rw.checkedAt ? `Checked ${when(rw.checkedAt)}. ` : ""}<a href="${esc(rw.url)}" rel="noopener">This token on Repeat Winners →</a></p>`;
  } else {
    h += `<p class="faint">No wallet on the list holds or recently traded this token. <a href="${esc(rw.url)}" rel="noopener">This token on Repeat Winners →</a></p>`;
  }
  return h;
}

// Opening a numbered receipt expands the list first.
document.addEventListener("click", (e) => {
  const a = e.target.closest("a[data-receipt]");
  if (!a) return;
  e.preventDefault();
  const li = document.getElementById(a.getAttribute("href").slice(1));
  if (!li) return;
  li.closest("details").open = true;
  li.scrollIntoView({ behavior: "smooth", block: "center" });
  li.classList.add("flash");
  setTimeout(() => li.classList.remove("flash"), 1600);
});

// ---------- brief view ----------
async function showBrief(mint) {
  const out = $("#brief-out");
  $("#mint").value = mint;
  if (!MINT.test(mint)) { out.innerHTML = `<p class="error">That does not look like a Solana token address.</p>`; return; }
  out.innerHTML = `<p class="skeleton">Checking holders, traders, price history and AVOID.NET… this takes a few seconds.</p>`;
  const btn = $("#brief-form button"); btn.disabled = true;
  try { out.innerHTML = renderBrief(await api(`/api/brief?mint=${encodeURIComponent(mint)}`)); }
  catch (err) { out.innerHTML = `<p class="error">${esc(err.message)}</p>`; }
  finally { btn.disabled = false; }
}
$("#brief-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const mint = $("#mint").value.trim();
  location.hash = `#/?mint=${encodeURIComponent(mint)}`;
});

// ---------- watchlist (this browser only) ----------
const readWatch = () => { try { const l = JSON.parse(localStorage.getItem(WATCH_KEY) || "[]"); return Array.isArray(l) ? l.filter((m) => MINT.test(m)) : []; } catch { return []; } };
const writeWatch = (l) => { try { localStorage.setItem(WATCH_KEY, JSON.stringify(l)); } catch { /* storage blocked */ } };

/** Hand-off from other tools: #/watch?add=<mint1>,<mint2> adds valid addresses, then the parameter is removed. */
function takeHandOff(query) {
  const raw = new URLSearchParams(query ?? "").get("add");
  if (raw === null) return;
  const asked = [...new Set(raw.split(",").map((x) => x.trim()).filter(Boolean))].slice(0, 50);
  const valid = asked.filter((m) => MINT.test(m));
  const l = readWatch();
  const added = valid.filter((m) => !l.includes(m));
  writeWatch([...l, ...added]);
  history.replaceState(null, "", `${location.pathname}${location.search}#/watch`);
  const skipped = asked.length - valid.length;
  $("#wallet-note").textContent = `Added ${added.length} token${added.length === 1 ? "" : "s"} from the link` +
    (valid.length > added.length ? `; ${valid.length - added.length} already on your list` : "") +
    (skipped ? `; skipped ${skipped} that ${skipped === 1 ? "is not a" : "are not"} Solana token address${skipped === 1 ? "" : "es"}` : "") + ".";
}

async function renderWatch() {
  const out = $("#watch-out");
  const list = readWatch();
  if (!list.length) { out.innerHTML = `<p class="faint">Nothing here yet.</p>`; return; }
  out.innerHTML = list.map((m) => `<div id="w-${m}"><article class="av-card"><div class="token-head"><span class="addr">${esc(m)}</span></div><p class="skeleton">Checking…</p><div class="watch-actions"><button class="av-btn" data-remove="${m}">Remove</button></div></article></div>`).join("");
  for (const m of list) {
    const el = document.getElementById(`w-${m}`);
    if (!el) continue;
    try {
      const b = await api(`/api/brief?mint=${encodeURIComponent(m)}`);
      el.innerHTML = renderBrief(b, { compact: true }).replace(/<\/article>$/, `<div class="watch-actions"><button class="av-btn" data-remove="${m}">Remove</button></div></article>`);
    } catch (err) {
      const sk = el.querySelector(".skeleton");
      if (sk) sk.outerHTML = `<p class="error">${esc(err.message)}</p>`;
    }
  }
}
$("#watch-out").addEventListener("click", (e) => {
  const m = e.target.dataset?.remove;
  if (!m) return;
  writeWatch(readWatch().filter((x) => x !== m));
  document.getElementById(`w-${m}`)?.remove();
  if (!readWatch().length) renderWatch();
});
$("#watch-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const m = $("#watch-mint").value.trim();
  if (!MINT.test(m)) { $("#wallet-note").textContent = "That does not look like a Solana token address."; return; }
  const l = readWatch();
  if (!l.includes(m)) writeWatch([...l, m]);
  $("#watch-mint").value = "";
  $("#wallet-note").textContent = "";
  renderWatch();
});

$("#connect").addEventListener("click", async () => {
  const note = $("#wallet-note");
  const provider = window.phantom?.solana ?? window.solana;
  if (!provider?.isPhantom) { note.innerHTML = `Phantom was not found in this browser. <a href="https://phantom.app/" rel="noopener">Get Phantom</a>, or add token addresses by hand.`; return; }
  try {
    // Read-only: Sentinel asks for the public address and never requests a signature.
    const { publicKey } = await provider.connect();
    const wallet = publicKey.toString();
    note.textContent = `Reading the tokens held by ${short(wallet)}…`;
    const { tokens } = await api(`/api/holdings?wallet=${encodeURIComponent(wallet)}`);
    if (!tokens.length) { note.textContent = "No tokens found in this wallet besides SOL and stablecoins."; return; }
    const l = readWatch();
    const added = tokens.filter((t) => !l.includes(t.mint));
    writeWatch([...l, ...added.map((t) => t.mint)]);
    note.textContent = `Added ${added.length} token${added.length === 1 ? "" : "s"} from your wallet (largest holdings first, up to 25).`;
    renderWatch();
  } catch (err) {
    note.textContent = err?.message || "Could not connect.";
  }
});

// ---------- public warnings ----------
function renderAfter(o) {
  if (!o) return `<span class="faint">Price afterwards: not available.</span>`;
  if (o.change === null) return `<span class="faint">Price afterwards: ${esc(o.note ?? "not available")}</span>`;
  const rc = o.receipts.map((r, i) => `<sup class="rc"><a href="${esc(r.url)}" title="${esc(r.endpoint)} · fetched ${esc(r.fetchedAt)} · sha256 ${esc(r.bodySha256)}" rel="noopener">[${i + 1}]</a></sup>`).join("");
  return `Price since the warning: <span class="num">${pct(o.change)}</span> in dollars, <span class="num">${pct(o.vsSol)}</span> against SOL${rc}` +
    `<div class="faint">From ${usd(o.before.token.usd)} (last hourly close before the warning, ${when(o.before.token.time)}) to ${usd(o.latest.token.usd)} (${when(o.latest.token.time)}).</div>`;
}

async function renderWarnings() {
  const out = $("#warnings-out");
  out.innerHTML = `<p class="skeleton">Loading…</p>`;
  try {
    const [h, list] = await Promise.all([api("/api/health"), api("/api/warnings")]);
    $("#status").innerHTML = `Watching ${h.watching} tokens, checked every ${h.checkHours} hours. ` +
      (h.recording ? `Recording on Solana ${esc(h.cluster)} from <a href="https://explorer.solana.com/address/${esc(h.wallet)}${h.cluster === "mainnet-beta" ? "" : "?cluster=" + esc(h.cluster)}" rel="noopener">${esc(short(h.wallet))}</a>.` : "On-chain recording is off.");
    if (!list.length) { out.innerHTML = `<p class="faint">No warnings issued yet.</p>`; return; }
    out.innerHTML = `<div class="av-rows">` + list.map((w) => `<div class="av-row critical warn-row"><div class="head"><b>${esc(w.symbol ?? short(w.mint))}</b><span class="av-tag critical">Warning</span><span class="faint">${when(w.issuedAt)}</span></div>
      <div class="addr">${esc(w.mint)}</div>
      <ul>${w.reasons.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>
      <div class="after" id="after-${esc(w.fingerprint)}"><span class="skeleton">Checking the price since…</span></div>
      <p class="faint">Fingerprint <code>${esc(w.fingerprint)}</code><br>
      ${w.solana ? `Recorded on Solana: <a href="${esc(w.solana.explorerUrl)}" rel="noopener">view transaction</a>` : "Not recorded on Solana."}
      · <a href="/api/warnings/${esc(w.fingerprint)}">warning JSON</a> · <a href="#/?mint=${esc(w.mint)}">brief now</a></p></div>`).join("") + `</div>` +
      `<p class="faint">Price afterwards uses CoinGecko's on-chain hourly candles, refreshed at most hourly. Data provided by <a href="https://www.coingecko.com/en/api" rel="noopener">CoinGecko</a>.</p>`;
    try {
      const outcomes = new Map((await api("/api/outcomes")).map((o) => [o.fingerprint, o]));
      for (const w of list) { const el = document.getElementById(`after-${w.fingerprint}`); if (el) el.innerHTML = renderAfter(outcomes.get(w.fingerprint)); }
    } catch (err) {
      document.querySelectorAll(".after").forEach((el) => (el.innerHTML = `<span class="faint">Price afterwards: ${esc(err.message)}</span>`));
    }
  } catch (err) {
    out.innerHTML = `<p class="error">${esc(err.message)}</p>`;
  }
}

// ---------- public scorecard ----------
const day = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { dateStyle: "medium", timeZone: "UTC" });
const rate = (fell, n) => (n ? `${((fell / n) * 100).toFixed(1)}%` : "—");
function horizonCell(h) {
  if (h.status === "done") return `<span class="num ${h.change < 0 ? "down" : h.change > 0 ? "up" : ""}">${pct(h.change)}</span>`;
  if (h.status === "too_early") return `<span class="faint">too early<br><small>ready ${esc(day(h.readyOn))}</small></span>`;
  return `<span class="faint">no data</span>`;
}
function fellCell(f) {
  if (f.status === "yes") return `<span class="av-tag critical">Yes</span><div class="faint small">${esc(day(f.day))}${f.windowComplete ? "" : " · window still open, not counted yet"}</div>`;
  if (f.status === "no") return `<span class="av-tag neutral">No</span><div class="faint small">lowest ${pct(f.lowest)}</div>`;
  if (f.status === "too_early") return `<span class="faint">too early</span><div class="faint small">${f.lowestSoFar === null ? "" : `lowest so far ${pct(f.lowestSoFar)} · `}complete ${esc(day(f.completeOn))}</div>`;
  return `<span class="faint">no data</span>`;
}

async function renderScorecard() {
  const out = $("#scorecard-out");
  out.innerHTML = `<p class="skeleton">Loading…</p>`;
  let r;
  try { r = await api("/api/scorecard"); }
  catch (err) { out.innerHTML = `<p class="error">${esc(err.message)}</p>`; return; }
  const sc = r.scorecard, c = sc.comparison, w = c.warnings, o = c.ordinaryDays;
  const rc = new Map(sc.receipts.map((x, i) => [x.id, { ...x, n: i + 1 }]));
  const ref = (id) => (rc.has(id) ? `<sup class="rc"><a href="#sc-rc-${rc.get(id).n}" data-receipt>[${rc.get(id).n}]</a></sup>` : "");

  let h = `<div class="av-callout ${c.tooSmall ? "warning" : "info"}"><p class="av-label">${c.tooSmall ? "Sample too small to judge" : "Result so far"}</p><p class="sc-sentence">${esc(c.sentence)}</p></div>`;
  h += `<div class="av-stats sc-stats">
    <div class="av-stat"><div class="num">${w.resolved}<small> of ${w.total}</small></div><div class="cap">warnings with a full 21 days</div></div>
    <div class="av-stat"><div class="num">${rate(w.fell, w.resolved)}</div><div class="cap">of those fell 50% within 21 days${w.resolved ? ` (${w.fell} of ${w.resolved})` : ""}</div></div>
    <div class="av-stat"><div class="num">${rate(o.fell, o.startDays)}</div><div class="cap">of ordinary days fell 50% within 21 days (${o.fell.toLocaleString("en-US")} of ${o.startDays.toLocaleString("en-US")})</div></div>
  </div>`;
  h += `<p class="faint">Ordinary days: ${o.tokens} watched token${o.tokens === 1 ? "" : "s"}, every day from ${esc(day(o.fromDay))} to ${esc(day(o.toDay))} with a daily close, excluding days a warning started from. Neighbouring days share most of their 21-day window, so they are not independent.${w.earlyHits ? ` ${w.earlyHits} warning${w.earlyHits === 1 ? " has" : "s have"} already fallen 50% but ${w.earlyHits === 1 ? "is" : "are"} not counted until the 21 days end.` : ""}</p>`;

  h += `<p class="av-label">Every warning</p>`;
  if (!sc.warnings.length) h += `<p class="faint">No warnings yet.</p>`;
  else {
    h += `<div class="av-table-wrap"><table class="av-table sc-table"><thead><tr><th>Token</th><th>Warned</th><th class="num">7 days</th><th class="num">21 days</th><th>Fell 50% within 21 days</th></tr></thead><tbody>`;
    for (const x of sc.warnings) {
      h += `<tr><td><b>${esc(x.symbol ?? short(x.mint))}</b>${ref(x.receipt)}<div class="faint small"><a href="#/?mint=${esc(x.mint)}">brief</a> · <a href="/api/warnings/${esc(x.fingerprint)}">warning</a></div></td>`;
      h += `<td data-label="Warned">${esc(when(x.issuedAt))}<div class="faint small">${x.startDay ? `from the ${esc(day(x.startDay))} close` : esc(x.note ?? "")}</div></td>`;
      h += `<td class="num" data-label="7 days">${horizonCell(x.d7)}</td><td class="num" data-label="21 days">${horizonCell(x.d21)}</td><td data-label="Fell 50% within 21 days">${fellCell(x.fell50)}</td></tr>`;
    }
    h += `</tbody></table></div>`;
    h += `<p class="faint">Change from the close of the last full day before the warning to the close 7 and 21 days later, in dollars. "Too early" until that day has closed.</p>`;
  }

  h += `<p class="av-label">Registered models</p>`;
  h += sc.models.length
    ? `<div class="av-rows compact">${sc.models.map((m) => `<div class="av-row"><b>${esc(m.name)}</b><span class="grow faint small">${m.registeredAt ? `registered ${esc(when(m.registeredAt))} · <a href="${esc(m.explorerUrl)}" rel="noopener">transaction</a>` : "not recorded on Solana yet, so not registered"} · <a href="/api/models/${esc(m.sha256)}">model file</a> · sha256 <code>${esc(m.sha256.slice(0, 16))}…</code></span></div>`).join("")}</div>`
    : `<p class="faint">No model registered yet. Today's warnings come from the fixed thresholds of Long Tail Ledger's study.</p>`;
  h += `<p class="faint">${esc(sc.modelRule)}</p>`;
  if (sc.ruleChanges?.length) h += `<p class="av-label">Rule changes</p><ul class="faint">${sc.ruleChanges.map((c) => `<li>From ${esc(c.from)}: ${esc(c.change)}</li>`).join("")}</ul>`;

  h += `<p class="av-label">This scorecard on Solana</p>`;
  const rec = r.record;
  h += `<div class="av-table-wrap"><table class="av-table"><tbody>
    <tr><td>Date</td><td>${esc(r.date)} · built ${esc(when(sc.generatedAt))}</td></tr>
    <tr><td>SHA-256</td><td><code>${esc(r.sha256)}</code></td></tr>
    <tr><td>Memo</td><td><code>${esc(r.memo ?? "—")}</code></td></tr>
    <tr><td>Transaction</td><td>${rec?.signature ? `<a href="${esc(rec.explorerUrl)}" rel="noopener">view on Solana Explorer</a>` : rec?.pending ? "sent, waiting for confirmation" : esc(rec?.note ?? "not recorded")}</td></tr>
    <tr><td>Exact JSON</td><td><a href="${esc(r.json)}">${esc(r.json)}</a></td></tr>
  </tbody></table></div>`;
  h += `<p class="faint">The SHA-256 of that JSON, byte for byte, is the hash in the memo. <a href="https://long-tail-ledger-production.up.railway.app/#/verify" rel="noopener">Verify it in your browser →</a></p>`;
  if (r.history.length > 1) h += `<details class="receipts"><summary>Earlier scorecards (${r.history.length - 1})</summary><ol>${r.history.slice(1).map((d) => `<li>${esc(d.date)} · <a href="${esc(d.json)}">JSON</a>${d.explorerUrl ? ` · <a href="${esc(d.explorerUrl)}" rel="noopener">transaction</a>` : ""}</li>`).join("")}</ol></details>`;

  h += `<details class="receipts"><summary>${sc.receipts.length} receipts (one daily price series per token)</summary><ol>${sc.receipts.map((x, i) => `<li id="sc-rc-${i + 1}">${esc(x.mint)} · ${esc(x.endpoint)} · fetched ${esc(x.fetchedAt)}<br>${esc(x.url)}<br>sha256 ${esc(x.bodySha256)}</li>`).join("")}</ol></details>`;
  h += `<p class="faint">Rebuilt once a day (UTC); warnings issued after ${esc(when(sc.generatedAt))} appear in the next day's scorecard. Measured outcomes, not predictions. Not financial advice. Data provided by <a href="https://www.coingecko.com/en/api" rel="noopener">CoinGecko</a>.</p>`;
  out.innerHTML = `<article class="av-card">${h}</article>`;
}

// ---------- replay ----------
const RULE_NAMES = { price_vs_sol_14d: "fell against SOL", from_peak_so_far: "far below its peak" };
function replayChart(r) {
  const pts = r.points.filter((p) => p[1] > 0);
  if (pts.length < 2) return "";
  const W = 720, H = 220, L = 8, R = 8, T = 10, B = 22;
  const t0 = Date.parse(pts[0][0]), t1 = Date.parse(pts[pts.length - 1][0]);
  const lo = Math.log(Math.min(...pts.map((p) => p[1]))), hi = Math.log(Math.max(...pts.map((p) => p[1])));
  const x = (d) => L + ((Date.parse(d) - t0) / Math.max(1, t1 - t0)) * (W - L - R);
  const y = (v) => T + (1 - (Math.log(v) - lo) / Math.max(1e-9, hi - lo)) * (H - T - B);
  const line = pts.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join("");
  let g = `<path d="${line}" fill="none" stroke="var(--c-text-secondary)" stroke-width="1.5"/>`;
  if (r.collapse) g += `<line x1="${x(r.collapse.day)}" x2="${x(r.collapse.day)}" y1="${T}" y2="${H - B}" stroke="var(--c-critical)" stroke-dasharray="4 3"/><text x="${Math.min(x(r.collapse.day) + 4, W - 90)}" y="${T + 10}" font-size="11" fill="var(--c-critical)">collapse ${esc(r.collapse.day)}</text>`;
  for (const w of r.warnings) {
    const c = w.fell50 === true ? "var(--c-critical)" : w.fell50 === false ? "var(--c-text-faint)" : "var(--c-caution)";
    g += `<circle cx="${x(w.day).toFixed(1)}" cy="${y(w.price).toFixed(1)}" r="3.5" fill="${c}"><title>${esc(w.day)}: warning (${w.rules.map((k) => RULE_NAMES[k] ?? k).join(", ")}). ${w.fell50 === null ? "21 days not over yet" : w.fell50 ? "halved within 21 days" : "did not halve within 21 days"}</title></circle>`;
  }
  g += `<text x="${L}" y="${H - 6}" font-size="11" fill="var(--c-text-muted)">${esc(pts[0][0])}</text><text x="${W - R}" y="${H - 6}" font-size="11" text-anchor="end" fill="var(--c-text-muted)">${esc(pts[pts.length - 1][0])}</text>`;
  return `<figure class="replay-chart"><svg viewBox="0 0 ${W} ${H}" width="100%" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Daily price, log scale, with each replayed warning marked">${g}</svg>
    <figcaption class="faint small">Daily price in dollars, log scale. Dots are warnings: <span style="color:var(--c-critical)">●</span> halved within 21 days · <span style="color:var(--c-text-faint)">●</span> did not · <span style="color:var(--c-caution)">●</span> too recent to tell. Hover a dot for details.</figcaption></figure>`;
}

async function showReplay(mint) {
  const out = $("#replay-out");
  $("#replay-mint").value = mint;
  if (!MINT.test(mint)) { out.innerHTML = `<p class="error">That is not a Solana token address.</p>`; return; }
  out.innerHTML = `<p class="skeleton">Replaying every day of its history…</p>`;
  let r;
  try { r = await api(`/api/replay?mint=${encodeURIComponent(mint)}`); }
  catch (err) { out.innerHTML = `<p class="error">${esc(err.message)}</p>`; return; }
  const s = r.summary, name = r.token.symbol ?? short(mint);
  const rate = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : "—");
  let head;
  if (r.collapse && r.runUp) head = `Sentinel would have warned on <b>${esc(r.runUp.day)}</b>, <b>${r.runUp.leadDays} day${r.runUp.leadDays === 1 ? "" : "s"}</b> before ${esc(name)} collapsed on ${esc(r.collapse.day)}.`;
  else if (r.collapse) head = `${esc(name)} collapsed on ${esc(r.collapse.day)}, and Sentinel would <b>not</b> have warned in the ${r.runUpDays} days before.`;
  else head = `${esc(name)} has not collapsed (fallen 90% from its peak) in this history.`;
  let h = `<div class="av-callout ${r.collapse && !r.runUp ? "warning" : "info"}"><p class="av-label">${esc(r.token.name ?? name)}</p><p class="sc-sentence">${head}</p></div>`;
  h += `<div class="av-stats sc-stats">
    <div class="av-stat"><div class="num">${s.warnings}</div><div class="cap">warnings it would have sent${r.collapse ? ", all before the collapse" : ""}</div></div>
    <div class="av-stat"><div class="num">${rate(s.fell50, s.resolved)}</div><div class="cap">of those halved within ${r.followDays} days (${s.fell50} of ${s.resolved})</div></div>
    <div class="av-stat"><div class="num">${rate(s.ordinaryFell50, s.ordinaryDays)}</div><div class="cap">of ordinary days halved within ${r.followDays} days (${s.ordinaryFell50.toLocaleString("en-US")} of ${s.ordinaryDays.toLocaleString("en-US")})</div></div>
  </div>`;
  h += replayChart(r);
  const better = s.resolved && s.ordinaryDays ? s.fell50 / s.resolved - s.ordinaryFell50 / s.ordinaryDays : null;
  if (better !== null) h += `<p>${better > 0.02 ? `For this token, a warning was followed by a halving more often than an ordinary day was.` : better < -0.02 ? `For this token, a warning was followed by a halving <b>less</b> often than an ordinary day was: the warnings did not help here.` : `For this token, warnings and ordinary days were followed by a halving about equally often: the warnings did not add much here.`} One token proves little either way; the <a href="#/scorecard">scorecard</a> tracks live warnings across every watched token.</p>`;
  if (r.inStudy) h += `<div class="av-callout warning"><p class="av-label">Not an independent test</p><p>This token was in Long Tail Ledger's study, which set the thresholds these rules use${r.inStudy.collapseDay ? ` (the study recorded its collapse on ${esc(r.inStudy.collapseDay)})` : ""}. A replay on it shows how the rules behave, not how well they predict tokens they have never seen. The <a href="#/scorecard">scorecard</a> is the test on new data.</p></div>`;
  if (r.warnings.length) {
    h += `<details class="receipts"><summary>Every replayed warning (${r.warnings.length})</summary><div class="av-table-wrap"><table class="av-table"><thead><tr><th>Day</th><th>Why</th><th class="num">Lowest in 21 days</th><th>Halved?</th></tr></thead><tbody>`;
    for (const w of r.warnings) h += `<tr><td>${esc(w.day)}${w.beforeCollapse ? "" : ` <span class="faint small">after collapse</span>`}</td><td>${w.rules.map((k) => esc(RULE_NAMES[k] ?? k)).join(", ")}</td><td class="num">${pct(w.lowWithin21)}</td><td>${w.fell50 === null ? "too recent" : w.fell50 ? "yes" : "no"}</td></tr>`;
    h += `</tbody></table></div></details>`;
  }
  h += `<p class="faint small">Rules replayed: ${r.rulesUsed.map((u) => `${esc(u.label)} (fires below ${pct(u.threshold)})`).join("; ")}. Left out: ${r.rulesSkipped.map((u) => esc(u.why)).join(" ")} AVOID.NET events are left out too: the replay cannot know what was on AVOID.NET on a past day. After a collapse the measured signs stop warning, as in the live agent. One check a day at 00:00 UTC; the live agent checks every few hours, so it can warn a little earlier. "Collapse" is Long Tail Ledger's definition: the first day at or below 10% of the highest daily price so far. Thresholds as of ${esc(r.thresholdsAsOf)}.</p>`;
  h += `<details class="receipts"><summary>${r.receipts.length} receipts</summary><ol>${r.receipts.map((x) => `<li>${esc(x.endpoint ?? "")} · fetched ${esc(x.fetchedAt ?? "")}<br>${esc(x.url ?? "")}<br>sha256 ${esc(x.bodySha256 ?? "")}</li>`).join("")}</ol></details>`;
  h += `<p class="faint">A replay of past prices, not a prediction. Not financial advice. Data provided by <a href="https://www.coingecko.com/en/api" rel="noopener">CoinGecko</a>.</p>`;
  out.innerHTML = `<article class="av-card">${h}</article>`;
}
$("#replay-form")?.addEventListener("submit", (e) => { e.preventDefault(); location.hash = `#/replay?mint=${encodeURIComponent($("#replay-mint").value.trim())}`; });

// ---------- router ----------
function route() {
  const [path, query] = location.hash.replace(/^#/, "").split("?");
  const view = { "/watch": "watch", "/warnings": "warnings", "/scorecard": "scorecard", "/replay": "replay", "/about": "about" }[path] ?? "brief";
  document.querySelectorAll("[data-view]").forEach((s) => (s.hidden = s.dataset.view !== view));
  document.querySelectorAll(".av-nav a").forEach((a) => a.classList.toggle("active", a.dataset.route === view));
  if (view === "brief") { const m = new URLSearchParams(query ?? "").get("mint"); if (m) showBrief(m); }
  if (view === "watch") { takeHandOff(query); renderWatch(); }
  if (view === "warnings") renderWarnings();
  if (view === "scorecard") renderScorecard();
  if (view === "replay") { const m = new URLSearchParams(query ?? "").get("mint"); if (m) showReplay(m); }
  window.scrollTo(0, 0);
}
window.addEventListener("hashchange", route);
route();
