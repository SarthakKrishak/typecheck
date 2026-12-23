// The relay against a stand-in for Supabase's REST API that is down at first.
import { after, before, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const dir = mkdtempSync(join(tmpdir(), "keyko-db-"));
const pidOf = (id) => createHash("sha256").update(id).digest("hex").slice(0, 16);
const row = (pid, name, trophies) => ({ pid, name, color: "#111111", style: "brawler", trophies, played: 9, wins: 5, best_wpm: 70 });
const [VET, LOCAL] = [pidOf("client-id-veteran"), pidOf("client-id-local")];

const table = new Map([[VET, row(VET, "Veteran", 500)]]);
const bouts = [];
let failures = 2; // "down" for the first requests
const supabase = createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const reply = (code, json) => { res.writeHead(code, { "content-type": "application/json" }); res.end(json === undefined ? undefined : JSON.stringify(json)); };
  if (req.headers.apikey !== "sb_secret_test") return reply(401, {});
  if (failures-- > 0) return reply(503, {});
  const m = body ? JSON.parse(body) : null;
  if (req.url.startsWith("/rest/v1/rpc/record_bout")) {
    bouts.push(m);
    const r = table.get(m.p_pid) ?? row(m.p_pid, m.p_name, 0);
    table.set(m.p_pid, { ...r, name: m.p_name, trophies: Math.max(0, r.trophies + m.p_delta) });
    return reply(200, table.get(m.p_pid));
  }
  if (req.method === "POST") { for (const r of m) if (!table.has(r.pid)) table.set(r.pid, r); return reply(201); }
  if (req.method === "PATCH") { const pid = req.url.split("eq.")[1]; table.set(pid, { ...table.get(pid), ...m }); return reply(204); }
  return reply(200, [...table.values()]);
});

let relay, port;
const get = async (path, init) => (await fetch(`http://127.0.0.1:${port}${path}`, init)).json();
async function eventually(check, ms = 12_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 500));
  }
}

before(async () => {
  await new Promise((r) => supabase.listen(0, "127.0.0.1", r));
  const old = (pid, name, trophies) => ({ pid, name, color: "#111111", style: "brawler", trophies, played: 1, wins: 1, bestWpm: 50, updatedAt: 1, grownAt: 1 });
  writeFileSync(join(dir, "lb.json"), JSON.stringify([old(VET, "Veteran", 36), old(LOCAL, "Local", 72)]));
  relay = spawn(process.execPath, [fileURLToPath(new URL("./race-server.mjs", import.meta.url))], {
    env: { ...process.env, PORT: "0", TRUST_PROXY: "none", ALLOWED_ORIGINS: "", LEADERBOARD_FILE: join(dir, "lb.json"), STATS_FILE: join(dir, "stats.json"), SUPABASE_URL: `http://127.0.0.1:${supabase.address().port}`, SUPABASE_SECRET_KEY: "sb_secret_test" },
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
  supabase.close();
  rmSync(dir, { recursive: true, force: true });
});

it("saves the leaderboard to Supabase, riding out an outage", async () => {
  // Supabase's trophies win over an older local file; fighters it lacks are added.
  const board = await eventually(async () => { const b = await get("/lb?arena=all"); return b.players[0]?.trophies === 500 && b; });
  assert.deepEqual(board.players.map((p) => [p.name, p.trophies]), [["Veteran", 500], ["Local", 72]]);
  assert.equal(table.get(LOCAL).trophies, 72);

  // A ranked bout one side walks out of.
  const join1 = async (id, name) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise((r) => ws.once("open", r));
    ws.send(JSON.stringify({ t: "mm.queue", v: 1, clientId: id, profile: { name, color: "#e63946", style: "boxer" }, stats: {}, sport: "boxing" }));
    return ws;
  };
  const a = await join1("client-id-veteran", "Veteran"), b = await join1("client-id-local", "Local");
  await new Promise((r) => b.on("message", (m) => { if (JSON.parse(m).t === "mm.matched") r(); }));
  b.close();
  await eventually(() => bouts.length === 2);
  const of = (pid) => bouts.find((x) => x.p_pid === pid);
  assert.deepEqual([of(VET).p_delta, of(VET).p_won, of(LOCAL).p_delta, of(LOCAL).p_won], [30, true, -18, false]);
  assert.notEqual(of(VET).p_bout, of(LOCAL).p_bout);
  a.close();

  // A new look reaches Supabase; trophies sent along with it are ignored.
  await get("/lb", { method: "POST", body: JSON.stringify({ clientId: "client-id-local", name: "Renamed", color: "#1d4ed8", style: "brawler", trophies: 9999 }) });
  await eventually(() => table.get(LOCAL).name === "Renamed");
  assert.equal(table.get(LOCAL).trophies, 54);
});
