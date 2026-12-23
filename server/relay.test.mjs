// End-to-end tests for the relay: starts the real server on a free port and
// plays against it over WebSockets. Tests run concurrently (~25 s in total,
// mostly the real 7.5 s pre-fight intro). Run with `npm test`.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { connect as tcp } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { wordAttack } from "../src/arena/game/rules.ts";

const dir = mkdtempSync(join(tmpdir(), "keyko-relay-"));
let relay, port;
/** Resolves once the ranked pair has met, so the CPU test can't be matched with them. */
let rankedPaired;
const publicQueueFree = new Promise((r) => { rankedPaired = r; });

/** A client that remembers every message and can wait for the next match. */
async function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  const seen = [];
  const waiters = new Set();
  ws.on("message", (b) => { seen.push(JSON.parse(String(b))); for (const w of [...waiters]) w(); });
  await new Promise((r, j) => { ws.once("open", r); ws.once("error", j); });
  return {
    ws, seen,
    send: (m) => ws.send(JSON.stringify(m)),
    close: () => ws.close(),
    until: (test, ms = 20_000) => new Promise((resolve, reject) => {
      const check = () => { const m = seen.find(test); if (m) { clearTimeout(t); waiters.delete(check); resolve(m); } };
      const t = setTimeout(() => { waiters.delete(check); reject(new Error(`timed out; saw ${seen.map((m) => m.t).join(",")}`)); }, ms);
      waiters.add(check);
      check();
    }),
  };
}
const is = (t) => (m) => m.t === t;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const who = (name) => ({ v: 1, clientId: `client-id-${name}`, profile: { name, color: "#e63946", style: "boxer", catchphrase: "" }, stats: { played: 0, wins: 0, trophies: 0, bestWpm: 0 }, sport: "boxing" });
const board = async () => (await (await fetch(`http://127.0.0.1:${port}/lb?arena=0&limit=100`)).json()).players;

before(async () => {
  writeFileSync(join(dir, "leaderboard.json"), "{not json");
  relay = spawn(process.execPath, [fileURLToPath(new URL("./race-server.mjs", import.meta.url))], {
    env: { ...process.env, PORT: "0", TRUST_PROXY: "none", ALLOWED_ORIGINS: "", SUPABASE_SECRET_KEY: "", RACE_MAX_CONN_PER_IP: "100", LEADERBOARD_FILE: join(dir, "leaderboard.json"), STATS_FILE: join(dir, "stats.json"), STATS_TOKEN: "test-token" },
  });
  port = await new Promise((resolve, reject) => {
    let out = "";
    relay.stdout.on("data", (b) => { const m = /listening on :(\d+)/.exec((out += b)); if (m) resolve(Number(m[1])); });
    relay.once("exit", (c) => reject(new Error(`relay exited (${c})`)));
  });
});
after(async () => {
  relay.removeAllListeners("exit");
  await new Promise((r) => { relay.once("exit", r); relay.kill(); });
  rmSync(dir, { recursive: true, force: true });
});

describe("relay", { concurrency: true }, () => {
  it("answers a malformed URL with 400 and keeps running", async () => {
    const reply = await new Promise((resolve, reject) => {
      const s = tcp(port, "127.0.0.1", () => s.write("GET //host:abc/ HTTP/1.1\r\nHost: x\r\n\r\n"));
      s.once("data", (b) => { resolve(String(b)); s.destroy(); });
      s.once("error", reject);
    });
    assert.match(reply, /^HTTP\/1\.1 400/);
    assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 200);
  });

  it("keeps an unreadable leaderboard file instead of overwriting it", () => {
    assert.ok(readdirSync(dir).some((f) => f.startsWith("leaderboard.json.corrupt-")));
  });

  it("guards /stats with the token", async () => {
    const get = (t) => fetch(`http://127.0.0.1:${port}/stats`, { headers: { authorization: `Bearer ${t}` } });
    assert.equal((await get("wrong")).status, 401);
    assert.equal((await get("test-token")).status, 200);
  });

  it("tells cached classic clients that race rooms are gone", async () => {
    const c = await client();
    c.send({ t: "join", v: 1, code: "ABC", name: "Old", clientId: "old-client" });
    assert.match((await c.until(is("reject"))).reason, /retired/);
  });

  it("never pairs a player who cancelled", async () => {
    const a = await client(), b = await client();
    a.send({ t: "mm.queue", ...who("quitter"), room: "CANCEL" });
    await a.until(is("mm.queued"));
    a.send({ t: "mm.cancel" });
    b.send({ t: "mm.queue", ...who("waiter"), room: "CANCEL" });
    await b.until(is("mm.queued"));
    await wait(300);
    assert.ok(!b.seen.some(is("mm.matched")));
    a.close(); b.close();
  });

  it("awards a duel at once when the rival leaves during the intro", async () => {
    const a = await client(), b = await client();
    a.send({ t: "mm.queue", ...who("stays"), room: "DUEL22" });
    b.send({ t: "mm.queue", ...who("leaves"), room: "DUEL22" });
    const [ma, mb] = await Promise.all([a.until(is("mm.matched")), b.until(is("mm.matched"))]);
    assert.deepEqual(ma.words, mb.words);
    b.close();
    const over = await a.until(is("f.over"), 2000);
    assert.deepEqual([over.winner, over.reason], ["you", "forfeit"]);
    a.close();
  });

  it("referees a ranked bout: nothing before the bell, capped damage, recorded result", async () => {
    const a = await client(), b = await client();
    a.send({ t: "mm.queue", ...who("ranked-a") });
    b.send({ t: "mm.queue", ...who("ranked-b") });
    const m = await a.until(is("mm.matched")).finally(rankedPaired);
    a.send({ t: "f.state", s: { dealt: 100, self: 0, wpm: 100, seq: 1 } });
    await wait(m.startsIn + 500);
    assert.ok(!b.seen.some(is("f.opp")), "damage before the bell must not count");
    // Claims an instant K.O.; the referee only grants what's typeable so far.
    a.send({ t: "f.state", s: { dealt: 100, self: 0, wpm: 100, seq: 2 } });
    const first = await b.until(is("f.opp"));
    assert.ok(first.s.dealt < 30, `capped, got ${first.s.dealt}`);
    const beat = setInterval(() => a.send({ t: "f.state", s: { dealt: 100, self: 0, wpm: 100, seq: 3 } }), 250);
    const over = await b.until(is("f.over"), 25_000);
    clearInterval(beat);
    assert.deepEqual([over.winner, over.reason], ["opp", "ko"]);
    const players = await board();
    const row = (n) => players.find((p) => p.name === n);
    assert.deepEqual([row("ranked-a").trophies, row("ranked-a").wins, row("ranked-b").trophies, row("ranked-b").played], [36, 1, 0, 1]);
    a.close(); b.close();
  });

  it("runs a ranked CPU by the same damage rules as the app", async () => {
    await publicQueueFree;
    const a = await client();
    a.send({ t: "mm.queue", ...who("cpu-fighter") });
    a.send({ t: "mm.cpu" });
    const m = await a.until(is("mm.matched"));
    assert.ok(m.opponent.cpu);
    a.send({ t: "f.skip" });
    const typed = () => a.seen.filter(is("f.opp"));
    await a.until(() => typed().length >= 6, 40_000); // past the 5-word heavy threshold
    const snaps = typed().map((x) => x.s);
    let hits = 0, dealt = 0;
    snaps.forEach((s, i) => {
      if (s.act === "miss") return;
      const hit = wordAttack(m.words[i], s.combo, m.opponent.style, hits++);
      dealt = Math.round((dealt + hit.dmg) * 10) / 10;
      assert.deepEqual([s.act, s.heavy, s.dealt], [hit.kind, hit.heavy, dealt], `word ${i} "${m.words[i]}"`);
    });
    a.close();
  });

  it("runs a tag team room: CPUs fill in, spectators see the bout, leaving forfeits it", async () => {
    const host = await client(), mate = await client();
    host.send({ t: "tt.create", code: "TEAM22", ...who("host") });
    await host.until(is("tt.room"));
    mate.send({ t: "tt.join", code: "TEAM22", ...who("mate") });
    await mate.until(is("tt.room"));
    for (const team of [0, 1]) host.send({ t: "tt.cpu", team, tier: "toString" });
    const full = await host.until((m) => m.t === "tt.room" && m.teams.flat().every(Boolean));
    assert.deepEqual(full.teams.flat().map((m) => m.cpu).filter(Boolean), full.teams.flat().filter((m) => m.cpu).map(() => "brawler"));
    host.send({ t: "tt.start" });
    const bout = await host.until(is("tt.bout"));
    assert.equal(bout.words.length, 300);
    const youOf = (c) => c.seen.find(is("tt.room")).you;
    const fighter = bout.fighters.includes(youOf(mate)) ? mate : host;
    const watcher = fighter === mate ? host : mate;
    await wait(bout.startsIn + 200);
    fighter.send({ t: "tt.state", s: { dealt: 1, self: 0, wpm: 40, seq: 1 } });
    const side = bout.fighters.indexOf(youOf(fighter));
    await watcher.until((m) => m.t === "tt.f" && m.side === side);
    fighter.close();
    const over = await watcher.until(is("tt.boutOver"), 3000);
    assert.deepEqual([over.reason, over.winner], ["forfeit", side ? 0 : 1]);
    watcher.close();
  });
});
