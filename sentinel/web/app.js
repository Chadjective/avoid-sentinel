// AVOID Sentinel web client. No framework, no build step.
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const WATCH_KEY = "sentinel.watchlist.v1";

// ---------- formatting ----------
function fmtNumber(v, unit) {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v !== "number") return esc(v);
  if (String(unit).toLowerCase() === "usd") {
    const a = Math.abs(v);
    if (a >= 1e9) return "$" + (v / 1e9).toFixed(2) + "B";
    if (a >= 1e6) return "$" + (v / 1e6).toFixed(2) + "M";
    if (a >= 1e3) return "$" + (v / 1e3).toFixed(1) + "K";
    if (a >= 1) return "$" + v.toFixed(2);
    return "$" + v.toPrecision(3);
  }
  if (unit === "%" || unit === "pct") return v.toFixed(1) + "%";
  if (unit === "ratio") return (v * 100).toFixed(1) + "%";
  return v.toLocaleString("en-US", { maximumFractionDigits: 2 });
}
const pct = (x) => { if (x === null || x === undefined) return "—"; const v = x * 100; return (v >= 0 ? "+" : "") + v.toFixed(Math.abs(v) < 10 ? 1 : 0) + "%"; };
const when = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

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
  const ref = (r) => (r && idx.has(r.id) ? `<sup><a href="#rc-${key}-${idx.get(r.id)}" data-receipt>[${idx.get(r.id)}]</a></sup>` : "");
  const name = b.token.name ? `${esc(b.token.name)}${b.token.symbol ? ` <span class="muted">${esc(b.token.symbol)}</span>` : ""}` : "Unknown token";
  const label = { warning: "Warning", brief: "Risks noted", quiet: "Nothing flagged" }[b.decision];

  let h = `<article class="card"><div class="token-head"><h3>${name}</h3><span class="verdict ${b.decision}">${label}</span></div>`;
  h += `<div class="addr">${esc(b.token.mint)} · checked ${when(b.asOf)}</div>`;
  if (b.reasons.length) h += `<ul class="reasons">${b.reasons.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>`;
  if (b.risks.length) h += `<div class="flags"><b>Risk flags:</b> ${b.risks.map((r) => `${esc(r.text)}${ref(r.receipt)}`).join("; ")}</div>`;
  if (compact) return h + `<p><a href="#/?mint=${esc(b.token.mint)}">Full brief with receipts →</a></p></article>`;

  if (b.facts.length) {
    h += `<h4>Facts</h4><div class="table-wrap"><table><tbody>`;
    for (const f of b.facts) h += `<tr><td>${esc(f.label)}</td><td class="num">${fmtNumber(f.value, f.unit)}${ref(f.receipt)}</td></tr>`;
    h += `</tbody></table></div>`;
  }
  if (b.signals.length) {
    h += `<h4>Measured warning signs</h4><div class="table-wrap"><table><thead><tr><th>Sign</th><th>Now</th><th>Fires at</th><th>Caught before collapse</th><th>Fired on survivors</th></tr></thead><tbody>`;
    for (const s of b.signals) {
      const t = s.threshold;
      h += `<tr class="${s.fired ? "sig-fired" : ""}"><td>${esc(s.label)}${s.note ? `<div class="muted">${esc(s.note)}</div>` : s.value === null ? `<div class="muted">Not enough daily prices in this window to measure</div>` : ""}</td>`;
      h += `<td class="num">${pct(s.value)}${s.receipts.map(ref).join("")}</td>`;
      h += `<td class="num">${t ? (t.direction === "below" ? "≤ " : "≥ ") + pct(t.threshold) : "—"}</td>`;
      h += `<td class="num">${t ? Math.round(t.hitRate * 100) + "%" : "—"}</td><td class="num">${t ? Math.round(t.falseAlarmRate * 100) + "%" : "—"}</td></tr>`;
    }
    h += `</tbody></table></div><p class="muted">● = fired now. Rates come from Long Tail Ledger's study of past Solana meme tokens.</p>`;
  }
  if (b.avoid) {
    h += `<h4>AVOID.NET record</h4><p><a href="${esc(b.avoid.url)}" rel="noopener">${esc(b.avoid.url.replace(/^https?:\/\//, ""))}</a>`;
    h += b.avoid.trustScore !== null ? ` · trust score <b>${b.avoid.trustScore}</b>/100${ref(b.avoid.receipt)}` : "";
    h += `</p>`;
    if (b.avoid.recentEvents.length) h += `<ul>${b.avoid.recentEvents.map((e) => `<li>${esc(e.date)}: ${esc(e.event)}${e.source_url ? ` (<a href="${esc(e.source_url)}" rel="noopener">source</a>)` : ""}</li>`).join("")}</ul>`;
  } else {
    h += `<p class="muted">AVOID.NET has no page for this token.</p>`;
  }
  h += `<details class="receipts"><summary>${b.receipts.length} receipts</summary><ol>`;
  b.receipts.forEach((r, i) => (h += `<li id="rc-${key}-${i + 1}">${esc(r.source)} · ${esc(r.endpoint)} · ${esc(r.fetchedAt)}<br>${esc(r.url.replace(/x_cg_pro_api_key=[^&]+/, "x_cg_pro_api_key=…"))}<br>sha256 ${esc(r.bodySha256)}</li>`));
  h += `</ol></details><p class="muted">Data provided by <a href="https://www.coingecko.com/en/api" rel="noopener">CoinGecko</a>.</p></article>`;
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
  li.style.background = "var(--flag-bg)";
  setTimeout(() => (li.style.background = ""), 1600);
});

// ---------- brief view ----------
async function showBrief(mint) {
  const out = $("#brief-out");
  $("#mint").value = mint;
  if (!MINT.test(mint)) { out.innerHTML = `<p class="error">That does not look like a Solana token address.</p>`; return; }
  out.innerHTML = `<p class="skeleton">Checking holders, price history and AVOID.NET… this takes a few seconds.</p>`;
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
const readWatch = () => { try { return JSON.parse(localStorage.getItem(WATCH_KEY) || "[]"); } catch { return []; } };
const writeWatch = (l) => { try { localStorage.setItem(WATCH_KEY, JSON.stringify(l)); } catch { /* storage blocked */ } };

async function renderWatch() {
  const out = $("#watch-out");
  const list = readWatch();
  if (!list.length) { out.innerHTML = `<p class="muted">Nothing here yet.</p>`; return; }
  out.innerHTML = list.map((m) => `<div class="card" id="w-${m}"><div class="watch-item"><span class="addr">${esc(m)}</span><button class="secondary" data-remove="${m}">Remove</button></div><p class="skeleton">Checking…</p></div>`).join("");
  for (const m of list) {
    const el = document.getElementById(`w-${m}`);
    try {
      const b = await api(`/api/brief?mint=${encodeURIComponent(m)}`);
      el.outerHTML = `<div id="w-${m}">${renderBrief(b, { compact: true }).replace("</article>", `<button class="secondary" data-remove="${m}">Remove</button></article>`)}</div>`;
    } catch (err) {
      el.querySelector(".skeleton").outerHTML = `<p class="error">${esc(err.message)}</p>`;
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
    note.textContent = `Reading the tokens held by ${wallet.slice(0, 4)}…${wallet.slice(-4)}…`;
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
async function renderWarnings() {
  const out = $("#warnings-out");
  out.innerHTML = `<p class="skeleton">Loading…</p>`;
  try {
    const [h, list] = await Promise.all([api("/api/health"), api("/api/warnings")]);
    $("#status").innerHTML = `Watching ${h.watching} tokens, checked every ${h.checkHours} hours. ` +
      (h.recording ? `Recording on Solana ${esc(h.cluster)} from <a href="https://explorer.solana.com/address/${esc(h.wallet)}${h.cluster === "mainnet-beta" ? "" : "?cluster=" + esc(h.cluster)}" rel="noopener">${esc(h.wallet.slice(0, 4))}…${esc(h.wallet.slice(-4))}</a>.` : "On-chain recording is off.");
    if (!list.length) { out.innerHTML = `<p class="muted">No warnings issued yet.</p>`; return; }
    out.innerHTML = list.map((w) => `<article class="card"><div class="token-head"><h3>${esc(w.symbol ?? w.mint.slice(0, 6))}</h3><span class="verdict warning">Warning</span></div>
      <div class="addr">${esc(w.mint)} · issued ${when(w.issuedAt)}</div>
      <ul class="reasons">${w.reasons.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>
      <p class="muted">Fingerprint <code>${esc(w.fingerprint)}</code><br>
      ${w.solana ? `Recorded on Solana: <a href="${esc(w.solana.explorerUrl)}" rel="noopener">view transaction</a>` : "Not recorded on Solana."}
      · <a href="/api/warnings/${esc(w.fingerprint)}">warning JSON</a> · <a href="#/?mint=${esc(w.mint)}">brief now</a></p></article>`).join("");
  } catch (err) {
    out.innerHTML = `<p class="error">${esc(err.message)}</p>`;
  }
}

// ---------- router ----------
function route() {
  const [path, query] = location.hash.replace(/^#/, "").split("?");
  const view = { "/watch": "watch", "/warnings": "warnings", "/about": "about" }[path] ?? "brief";
  document.querySelectorAll("[data-view]").forEach((s) => (s.hidden = s.dataset.view !== view));
  document.querySelectorAll("nav a").forEach((a) => a.classList.toggle("active", a.dataset.route === view));
  if (view === "brief") { const m = new URLSearchParams(query ?? "").get("mint"); if (m) showBrief(m); }
  if (view === "watch") renderWatch();
  if (view === "warnings") renderWarnings();
  window.scrollTo(0, 0);
}
window.addEventListener("hashchange", route);
route();
