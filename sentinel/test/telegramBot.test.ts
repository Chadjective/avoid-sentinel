import { describe, expect, it, vi } from "vitest";
import { BotLimiter, briefReply, HELP_TEXT, parseCommand, scrub, TelegramBot } from "../src/telegramBot.js";
import type { Brief } from "../src/brief.js";
import type { Receipt } from "../../engine/src/receipts.js";

const TOKEN = "123456789:AAH-fake_token_value_for_tests_only";
const MINT = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
const NOW = Date.parse("2026-12-04T12:00:00Z");
const receipt: Receipt = { id: "r1", source: "coingecko", endpoint: "token_info", url: "https://pro-api.coingecko.com/x", fetchedAt: "2026-12-04T12:00:00Z", bodySha256: "a".repeat(64), fromCache: false };

function brief(over: Partial<Brief> = {}): Brief {
  return {
    token: { mint: MINT, name: "dogwifhat", symbol: "WIF", coingeckoId: null }, asOf: "2026-12-04T12:00:00.000Z",
    facts: [{ key: "holders", label: "Holders", value: 200000, receipt }, { key: "price_usd", label: "Price", value: 0.5, unit: "USD", receipt }],
    risks: [], signals: [], avoid: null, decision: "warning", reasonItems: [], reasons: ["Holder count fell 1.2% over 14 days"], traders: null, mainPool: null,
    changes: null, repeatWinners: null, priceSource: null, receipts: [receipt], ...over,
  };
}

/** A mocked Telegram API: records every call; answers getMe, getUpdates (from a queue) and sendMessage. */
function mockTelegram(updates: any[][] = [], status = 200) {
  const calls: { method: string; body: any }[] = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const method = String(url).split("/").pop()!;
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ method, body });
    const json = method === "getMe" ? { ok: true, result: { username: "AvoidSentinelBot" } }
      : method === "getUpdates" ? { ok: true, result: updates.shift() ?? [] }
      : { ok: true, result: {} };
    return new Response(JSON.stringify(json), { status });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl, sent: () => calls.filter((c) => c.method === "sendMessage") };
}

const dm = (text: string, id = 1, from = 42) => ({ update_id: id, message: { message_id: id, date: NOW / 1000, text, chat: { id: from, type: "private" }, from: { id: from } } });
const group = (text: string, id = 1) => ({ update_id: id, message: { message_id: id, date: NOW / 1000, text, chat: { id: -100, type: "supergroup" }, from: { id: 7 } } });

function makeBot(tg: ReturnType<typeof mockTelegram>, briefFn = vi.fn(async () => brief())) {
  const logs: string[] = [];
  const bot = new TelegramBot({ token: TOKEN, siteUrl: "https://sentinel.example", brief: briefFn, fetchImpl: tg.fetchImpl, now: () => NOW, log: (m) => logs.push(m) });
  return { bot, logs, briefFn };
}

describe("parseCommand", () => {
  it("reads commands in private chats", () => {
    expect(parseCommand(`/brief ${MINT}`, "private", "AvoidSentinelBot")).toEqual({ name: "brief", arg: MINT });
    expect(parseCommand(`/brief@AvoidSentinelBot ${MINT}`, "private", "AvoidSentinelBot")).toEqual({ name: "brief", arg: MINT });
    expect(parseCommand("/start", "private", null)).toEqual({ name: "start", arg: "" });
    expect(parseCommand(MINT, "private", null)).toEqual({ name: "brief", arg: MINT });
    expect(parseCommand("hello", "private", null)).toBeNull();
  });
  it("answers in groups only when addressed to the bot, and never in channels", () => {
    expect(parseCommand(`/brief ${MINT}`, "group", "AvoidSentinelBot")).toBeNull();
    expect(parseCommand(`/brief@OtherBot ${MINT}`, "group", "AvoidSentinelBot")).toBeNull();
    expect(parseCommand(`/brief@avoidsentinelbot ${MINT}`, "supergroup", "AvoidSentinelBot")).toEqual({ name: "brief", arg: MINT });
    expect(parseCommand(MINT, "group", "AvoidSentinelBot")).toBeNull();
    expect(parseCommand(`/brief@AvoidSentinelBot ${MINT}`, "channel", "AvoidSentinelBot")).toBeNull();
  });
});

describe("limits and scrubbing", () => {
  it("allows 5 briefs per user per hour and has a global cap", () => {
    let t = NOW;
    const l = new BotLimiter(5, 7, () => t);
    for (let i = 0; i < 5; i++) expect(l.take("a")).toBe("ok");
    expect(l.take("a")).toBe("user");
    expect(l.take("b")).toBe("ok");
    expect(l.take("c")).toBe("ok");
    expect(l.take("d")).toBe("global");
    t += 3600_001;
    expect(l.take("a")).toBe("ok");
  });
  it("removes the token from text", () => {
    expect(scrub(`fetch failed https://api.telegram.org/bot${TOKEN}/getUpdates`, TOKEN)).not.toContain(TOKEN);
    expect(scrub("https://api.telegram.org/bot987654321:ZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ/x", "")).toBe("https://api.telegram.org/bot<token>/x");
  });
});

describe("briefReply", () => {
  it("has the verdict, what changed, key facts, the brief link, the receipts link and the disclaimer", () => {
    const t = briefReply(brief(), "https://sentinel.example");
    expect(t).toMatch(/^WARNING: dogwifhat \(WIF\)/);
    expect(t).toContain("- Holder count fell 1.2% over 14 days");
    expect(t).toContain("- Holders: 200,000");
    expect(t).toContain("- Price: $0.5000");
    expect(t).toContain(`Full brief: https://sentinel.example/#/?mint=${MINT}`);
    expect(t).toContain(`https://sentinel.example/api/brief?mint=${MINT}`);
    expect(t).toContain("Not financial advice");
    expect(t).toContain("Data provided by CoinGecko");
  });
  it("says when there is nothing to compare yet", () => {
    expect(briefReply(brief({ reasons: [], decision: "quiet" }), "https://s")).toContain("Nothing to compare yet");
  });
});

describe("TelegramBot with a mocked API", () => {
  it("answers /start and /help with usage and the disclaimer", async () => {
    const tg = mockTelegram([[dm("/start", 1), dm("/help", 2)]]);
    const { bot, briefFn } = makeBot(tg);
    await bot.init();
    expect(await bot.pollOnce()).toBe(200);
    expect(tg.sent().map((c) => c.body.text)).toEqual([HELP_TEXT, HELP_TEXT]);
    expect(HELP_TEXT).toContain("Not financial advice");
    expect(briefFn).not.toHaveBeenCalled();
  });
  it("answers /brief in plain text and moves the offset forward", async () => {
    const tg = mockTelegram([[dm(`/brief ${MINT}`, 10)], []]);
    const { bot, briefFn } = makeBot(tg);
    await bot.init();
    await bot.pollOnce();
    await bot.pollOnce();
    expect(briefFn).toHaveBeenCalledWith(MINT);
    const [reply] = tg.sent();
    expect(reply!.body.chat_id).toBe(42);
    expect(reply!.body.parse_mode).toBeUndefined();
    expect(reply!.body.text).toContain("WARNING: dogwifhat");
    const polls = tg.calls.filter((c) => c.method === "getUpdates");
    expect(polls[0]!.body).toMatchObject({ offset: 0, timeout: 50 });
    expect(polls[1]!.body.offset).toBe(11);
  });
  it("checks the address before any data call", async () => {
    const tg = mockTelegram([[dm("/brief not-an-address", 1), dm("/brief", 2), dm("/brief 0OIl0OIl0OIl0OIl0OIl0OIl0OIl0OIl0OIl", 3)]]);
    const { bot, briefFn } = makeBot(tg);
    await bot.pollOnce();
    expect(briefFn).not.toHaveBeenCalled();
    expect(tg.sent()).toHaveLength(3);
    expect(tg.sent()[0]!.body.text).toContain("does not look like a Solana token address");
  });
  it("limits each user to 5 briefs per hour", async () => {
    const tg = mockTelegram([Array.from({ length: 7 }, (_, i) => dm(`/brief ${MINT}`, i + 1))]);
    const { bot, briefFn } = makeBot(tg);
    await bot.pollOnce();
    expect(briefFn).toHaveBeenCalledTimes(5);
    expect(tg.sent().filter((c) => c.body.text.startsWith("Limit reached"))).toHaveLength(2);
  });
  it("ignores group messages not addressed to it, channel posts and old messages", async () => {
    const old = { ...dm(`/brief ${MINT}`, 5), message: { ...dm(`/brief ${MINT}`, 5).message, date: NOW / 1000 - 3600 } };
    const tg = mockTelegram([[group(`/brief ${MINT}`, 1), { update_id: 2, channel_post: { text: "/help", chat: { id: -5, type: "channel" } } }, old, group(`/brief@AvoidSentinelBot ${MINT}`, 6)]]);
    const { bot, briefFn } = makeBot(tg);
    await bot.init();
    await bot.pollOnce();
    expect(briefFn).toHaveBeenCalledTimes(1);
    expect(tg.sent()).toHaveLength(1);
    expect(tg.sent()[0]!.body.reply_to_message_id).toBe(6);
  });
  it("never logs message text, user ids or the token", async () => {
    const failing = vi.fn(async () => { throw new TypeError(`fetch failed for https://api.telegram.org/bot${TOKEN}/getUpdates`); }) as unknown as typeof fetch;
    const logs: string[] = [];
    const bot = new TelegramBot({ token: TOKEN, siteUrl: "https://s", brief: async () => brief(), fetchImpl: failing, now: () => NOW, log: (m) => logs.push(m) });
    expect(await bot.pollOnce()).toBe(0);
    const tg = mockTelegram([[dm(`/brief ${MINT}`, 1, 987654)]]);
    const b2 = makeBot(tg, vi.fn(async () => { throw new Error("upstream"); }));
    await b2.bot.pollOnce();
    const all = [...logs, ...b2.logs].join("\n");
    expect(all).not.toContain(TOKEN);
    expect(all).not.toContain("987654");
    expect(all).not.toContain(MINT);
    expect(tg.sent()[0]!.body.text).toContain("did not answer");
  });
});
