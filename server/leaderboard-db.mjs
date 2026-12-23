// Keeps the relay's in-memory leaderboard and the Supabase table in step.
// Supabase is the source of truth. Jobs run one at a time and in order, and are
// retried until they succeed, so an outage delays results instead of losing them.
import { FIGHTER_COLUMNS } from "./supabase.mjs";

const PAGE = 1000; // Supabase returns at most 1000 rows per request
const MAX_JOBS = 5000;
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms).unref?.(); });

const toRow = (e) => ({ pid: e.pid, name: e.name, color: e.color, style: e.style, trophies: e.trophies, played: e.played, wins: e.wins, best_wpm: e.bestWpm || 0 });
const fromRow = (r) => ({ pid: r.pid, name: r.name, color: r.color, style: r.style, trophies: r.trophies, played: r.played, wins: r.wins, bestWpm: r.best_wpm });

/**
 * @param onRows called with rows as Supabase has them (all of them after the
 *   first sync, then one after each recorded bout)
 */
export function createLeaderboardDb({ url, key, onRows }) {
  const headers = { apikey: key, "content-type": "application/json" };
  // Old-style service_role keys are JWTs and must also be sent as the bearer.
  if (key.startsWith("eyJ")) headers.authorization = `Bearer ${key}`;

  async function call(path, init = {}) {
    const res = await fetch(`${url}/rest/v1/${path}`, { ...init, headers: { ...headers, ...init.headers }, signal: AbortSignal.timeout(10_000) });
    if (res.ok) return res.status === 201 || res.status === 204 ? null : res.json();
    const err = new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    // The request itself is bad, so retrying can't help. (401/403 = wrong key:
    // keep retrying, results are saved once the key is fixed and nothing restarts.)
    err.fatal = [400, 409, 422].includes(res.status);
    throw err;
  }

  const jobs = [];
  let running = null;
  async function run() {
    let wait = 1000;
    while (jobs.length) {
      try {
        await jobs[0]();
        wait = 1000;
        jobs.shift();
      } catch (e) {
        console.warn(`[race-server] leaderboard database: ${e?.message}${e?.fatal ? " (skipped)" : ""}`);
        if (e?.fatal) { jobs.shift(); continue; }
        await sleep(wait);
        wait = Math.min(60_000, wait * 2);
      }
    }
    running = null;
  }
  function enqueue(job) {
    if (jobs.length >= MAX_JOBS) { console.warn("[race-server] leaderboard database: queue full, result not saved"); return; }
    jobs.push(job);
    running ??= run();
  }

  return {
    /** Load everything, first adding any locally saved fighters Supabase doesn't have. */
    sync(localEntries) {
      const local = localEntries.map(toRow);
      enqueue(async () => {
        for (let i = 0; i < local.length; i += PAGE) {
          await call("fighters?on_conflict=pid", { method: "POST", headers: { prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify(local.slice(i, i + PAGE)) });
        }
      });
      // Its own job, so a rejected local file can't stop the load.
      enqueue(async () => {
        const all = [];
        for (;;) {
          const page = await call(`fighters?select=${FIGHTER_COLUMNS}&order=trophies.desc,pid&limit=${PAGE}&offset=${all.length}`);
          all.push(...page);
          if (page.length < PAGE) break;
        }
        onRows(all.map(fromRow));
        console.log(`[race-server] leaderboard database: ${all.length} fighters loaded`);
      });
    },
    /** Save one refereed result. `bout` makes a retry harmless. */
    record(bout, p, { delta, won, wpm }) {
      const body = JSON.stringify({ p_bout: bout, p_pid: p.pid, p_name: p.name, p_color: p.color, p_style: p.style, p_delta: delta, p_won: won, p_wpm: wpm });
      enqueue(async () => { onRows([fromRow(await call("rpc/record_bout", { method: "POST", body }))]); });
    },
    /** Save a listed fighter's new name / colour / style. */
    look({ pid, name, color, style }) {
      const body = JSON.stringify({ name, color, style });
      enqueue(() => call(`fighters?pid=eq.${pid}`, { method: "PATCH", headers: { prefer: "return=minimal" }, body }));
    },
    /** Resolves when everything is saved, or after `ms`. */
    drain: (ms) => Promise.race([running ?? Promise.resolve(), sleep(ms)]),
  };
}
