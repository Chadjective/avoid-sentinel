/**
 * Optional Telegram alerts: when TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are
 * both set, each new warning is posted to that chat. With either unset, this
 * does nothing. The bot token is never logged: errors report the HTTP status only.
 */
import type { IssuedWarning } from "./watchlist.js";

export const DEFAULT_SITE_URL = "https://avoid-sentinel-production.up.railway.app";

export interface TelegramConfig { token: string; chatId: string; siteUrl: string }

export function telegramConfig(env: Record<string, string | undefined>): TelegramConfig | null {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = env.TELEGRAM_CHAT_ID?.trim();
  if (!token || !chatId) return null;
  return { token, chatId, siteUrl: (env.SENTINEL_SITE_URL || DEFAULT_SITE_URL).replace(/\/$/, "") };
}

const html = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]!));

/** The message text (Telegram HTML): token, reasons, links to the brief and the Solana record. */
export function telegramMessage(w: IssuedWarning, siteUrl: string): string {
  const name = w.warning.symbol ?? `${w.warning.mint.slice(0, 4)}…${w.warning.mint.slice(-4)}`;
  const lines = [`<b>AVOID Sentinel warning: ${html(name)}</b>`, `<code>${w.warning.mint}</code>`, ""];
  for (const r of w.warning.reasons) lines.push(`• ${html(r)}`);
  lines.push("", `<a href="${siteUrl}/#/?mint=${w.warning.mint}">Brief on Sentinel</a>`);
  lines.push(w.record ? `<a href="${w.record.explorerUrl}">Solana record</a>` : "Not recorded on Solana.");
  lines.push("", "Measured signs, not predictions. Not financial advice.");
  return lines.join("\n");
}

export async function postToTelegram(w: IssuedWarning, cfg: TelegramConfig, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const r = await fetchImpl(`https://api.telegram.org/bot${cfg.token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: cfg.chatId, text: telegramMessage(w, cfg.siteUrl), parse_mode: "HTML", disable_web_page_preview: true }),
    });
    if (!r.ok) console.error(`telegram: post failed with HTTP ${r.status}`);
    return r.ok;
  } catch (err) {
    // The request URL holds the token, so never print the error object itself.
    console.error(`telegram: post failed (${(err as Error)?.name ?? "error"})`);
    return false;
  }
}
