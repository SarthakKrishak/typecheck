// KeyKO relay usage dashboard. Plain DOM, no dependencies; every value from
// the API is written with textContent (never parsed as HTML).
(() => {
  "use strict";
  const KEY = "keyko_stats_token";
  const $ = (id) => document.getElementById(id);
  const NS = "http://www.w3.org/2000/svg";
  let data = null;
  let days = 30;
  let timer = 0;

  const fmt = (n) => (Number.isFinite(n) ? n.toLocaleString() : "—");
  const el = (tag, props = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "class") n.className = v; else if (k === "text") n.textContent = v; else n.setAttribute(k, v);
    }
    for (const c of kids) if (c != null) n.append(c);
    return n;
  };
  const svg = (tag, attrs = {}) => {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
    return n;
  };

  // ── auth ────────────────────────────────────────────────────────────
  const token = () => sessionStorage.getItem(KEY) || "";
  function showLogin(msg) {
    clearInterval(timer);
    $("app").classList.add("hidden");
    $("login").classList.remove("hidden");
    $("login-error").textContent = msg || "";
    $("token").focus();
  }
  $("login-form").addEventListener("submit", (e) => {
    e.preventDefault();
    sessionStorage.setItem(KEY, $("token").value.trim());
    $("token").value = "";
    load();
  });
  $("logout").addEventListener("click", () => { sessionStorage.removeItem(KEY); showLogin(""); });
  $("refresh").addEventListener("click", () => load());
  for (const b of document.querySelectorAll("[data-days]")) {
    b.addEventListener("click", () => {
      days = Number(b.dataset.days);
      for (const o of document.querySelectorAll("[data-days]")) o.setAttribute("aria-pressed", String(o === b));
      if (data) render();
    });
  }

  async function load() {
    if (!token()) { showLogin(""); return; }
    try {
      const res = await fetch("/stats", { headers: { authorization: `Bearer ${token()}` }, cache: "no-store" });
      if (res.status === 401) { sessionStorage.removeItem(KEY); showLogin("That token didn't work."); return; }
      if (!res.ok) { const j = await res.json().catch(() => ({})); showLogin(j.error || `Error ${res.status}`); return; }
      data = await res.json();
      $("login").classList.add("hidden");
      $("app").classList.remove("hidden");
      render();
      clearInterval(timer);
      timer = setInterval(load, 30_000);
    } catch {
      $("updated").textContent = "Couldn't reach the relay — retrying…";
    }
  }

  // ── data helpers ────────────────────────────────────────────────────
  /** The last `n` UTC days, oldest first, with zero-filled gaps. */
  function lastDays(n) {
    const byDate = new Map((data.days || []).map((d) => [d.date, d]));
    const out = [];
    const today = new Date(`${data.today?.date || new Date().toISOString().slice(0, 10)}T00:00:00Z`);
    for (let i = n - 1; i >= 0; i--) {
      const date = new Date(today.getTime() - i * 86400000).toISOString().slice(0, 10);
      out.push(byDate.get(date) || { date, visits: 0, visitors: 0, newVisitors: 0, players: 0, arenaPlayers: 0, peakConnections: 0, routes: {}, referrers: {}, countries: {}, devices: {}, counters: {} });
    }
    return out;
  }
  const sum = (list, f) => list.reduce((a, d) => a + (f(d) || 0), 0);
  const merge = (list, key) => {
    const m = {};
    for (const d of list) for (const [k, v] of Object.entries(d[key] || {})) m[k] = (m[k] || 0) + v;
    return m;
  };
  const c = (d, k) => (d.counters && d.counters[k]) || 0;
  const shortDate = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

  // ── rendering ───────────────────────────────────────────────────────
  function tiles(host, items) {
    host.replaceChildren(...items.map(([v, l]) => el("div", { class: "card tile" }, el("div", { class: "v", text: fmt(v) }), el("div", { class: "l", text: l }))));
  }

  /** Single-series daily bars: 2px gaps, rounded data ends, hover tooltip. */
  function bars(host, list, value, label) {
    const W = 560, H = 200, padL = 36, padB = 22, padT = 8;
    const vals = list.map(value);
    const max = Math.max(1, ...vals);
    const nice = niceMax(max);
    const plotW = W - padL, plotH = H - padB - padT;
    const step = plotW / list.length;
    const gap = Math.min(2, step * 0.3);
    const s = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `${label}, last ${list.length} days. Values are in the table below.` });
    // Recessive grid + y labels (3 lines).
    for (let i = 0; i <= 3; i++) {
      const y = padT + plotH - (plotH * i) / 3;
      s.append(svg("line", { x1: padL, x2: W, y1: y, y2: y, stroke: "var(--grid)", "stroke-width": 1 }));
      const t = svg("text", { x: padL - 6, y: y + 4, "text-anchor": "end", "font-size": 10, fill: "var(--text-secondary)" });
      t.textContent = fmt(Math.round((nice * i) / 3));
      s.append(t);
    }
    list.forEach((d, i) => {
      const v = vals[i];
      const h = (v / nice) * plotH;
      const x = padL + i * step + gap / 2;
      const w = Math.max(1, step - gap);
      if (v > 0) {
        const r = Math.min(4, w / 2, h);
        const y = padT + plotH - h, base = padT + plotH;
        // Rounded top, square base anchored to the axis.
        s.append(svg("path", { d: `M${x},${base}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${base}Z`, fill: "var(--series-1)" }));
      }
      // Hit target: the whole column, taller than the mark.
      const hit = svg("rect", { x: padL + i * step, y: padT, width: step, height: plotH, fill: "transparent" });
      hit.addEventListener("mousemove", (e) => tip(host, e, `${shortDate(d.date)}`, `${fmt(v)} ${label}`));
      hit.addEventListener("mouseleave", () => untip(host));
      s.append(hit);
    });
    // X labels: first, middle, last.
    for (const i of [0, Math.floor((list.length - 1) / 2), list.length - 1]) {
      const t = svg("text", { x: padL + i * step + step / 2, y: H - 6, "text-anchor": "middle", "font-size": 10, fill: "var(--text-secondary)" });
      t.textContent = shortDate(list[i].date);
      s.append(t);
    }
    host.replaceChildren(s, el("div", { class: "tooltip" }));
  }
  function niceMax(v) {
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    for (const m of [1, 1.5, 2, 3, 5, 10]) if (m * p >= v) return Math.max(3, m * p);
    return v;
  }
  function tip(host, e, title, body) {
    const t = host.querySelector(".tooltip");
    t.replaceChildren(el("div", { class: "muted", text: title }), el("b", { text: body }));
    t.style.display = "block";
    const r = host.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    t.style.left = `${Math.min(Math.max(0, x + 12), r.width - t.offsetWidth)}px`;
    t.style.top = `${Math.max(0, y - t.offsetHeight - 10)}px`;
  }
  const untip = (host) => { const t = host.querySelector(".tooltip"); if (t) t.style.display = "none"; };

  /** Ranked horizontal bars (top 8 + "Other"), value as text. */
  function breakdown(host, map, names = {}) {
    const entries = Object.entries(map).sort((a, b) => b[1] - a[1]);
    if (!entries.length) { host.replaceChildren(el("p", { class: "muted", text: "No data yet." })); return; }
    const top = entries.slice(0, 8);
    const rest = entries.slice(8).reduce((a, [, v]) => a + v, 0);
    if (rest) top.push(["other", rest]);
    const max = Math.max(...top.map(([, v]) => v));
    const total = entries.reduce((a, [, v]) => a + v, 0);
    host.replaceChildren(...top.map(([k, v]) => el("div", { class: "hbar", title: `${names[k] || k}: ${fmt(v)} (${Math.round((v / total) * 100)}%)` },
      el("span", { class: "name", text: names[k] || k }),
      el("span", { class: "track" }, (() => { const f = el("div", { class: "fill" }); f.style.width = `${(v / max) * 100}%`; return f; })()),
      el("span", { class: "num", text: `${fmt(v)} · ${Math.round((v / total) * 100)}%` }),
    )));
  }

  function table(list) {
    const cols = [
      ["Date", (d) => d.date],
      ["Visitors", (d) => d.visitors], ["New", (d) => d.newVisitors], ["Page views", (d) => d.visits],
      ["Players", (d) => d.players], ["Arena players", (d) => d.arenaPlayers], ["Peak online", (d) => d.peakConnections],
      ["Ranked vs players", (d) => c(d, "rankedHuman")], ["Ranked vs CPU", (d) => c(d, "rankedCpu")], ["Duels", (d) => c(d, "duels")],
      ["Tag team", (d) => c(d, "tagTeamMatches")], ["Race rooms", (d) => c(d, "raceRoomsCreated")], ["Races", (d) => c(d, "racesStarted")], ["Race joins", (d) => c(d, "raceJoins")],
    ];
    const head = el("tr", {}, ...cols.map(([h]) => el("th", { scope: "col", text: h })));
    const rows = [...list].reverse().map((d) => el("tr", {}, ...cols.map(([, f], i) => el(i ? "td" : "th", i ? {} : { scope: "row" }, document.createTextNode(i ? fmt(f(d)) : f(d))))));
    $("table").replaceChildren(el("thead", {}, head), el("tbody", {}, ...rows));
  }

  function render() {
    const live = data.live || {};
    $("updated").textContent = `Updated ${new Date(data.generatedAt).toLocaleTimeString()} · refreshes every 30 s`;
    tiles($("live"), [
      [live.connections, "connected now"],
      [live.fights, "1v1 bouts (players)"],
      [live.cpuFights, "ranked CPU bouts"],
      [live.searching, "searching for a match"],
      [live.racers, `racers in ${fmt(live.raceRooms)} rooms`],
      [live.teamPlayers, `tag team players in ${fmt(live.teamRooms)} rooms`],
      [live.leaderboardPlayers, "on the leaderboard"],
    ]);
    const list = lastDays(days);
    tiles($("range"), [
      [sum(list, (d) => d.visitors), `visitor-days (${days}d)`],
      [sum(list, (d) => d.newVisitors), "new visitors"],
      [sum(list, (d) => d.visits), "page views"],
      [sum(list, (d) => d.players), "player-days"],
      [sum(list, (d) => c(d, "rankedHuman") + c(d, "rankedCpu") + c(d, "duels")), "1v1 bouts"],
      [sum(list, (d) => c(d, "tagTeamMatches")), "tag team matches"],
      [sum(list, (d) => c(d, "racesStarted")), "races started"],
      [Math.max(0, ...list.map((d) => d.peakConnections || 0)), "peak concurrent"],
    ]);
    bars($("c-visitors"), list, (d) => d.visitors || 0, "visitors");
    bars($("c-players"), list, (d) => d.players || 0, "players");
    bars($("c-ranked"), list, (d) => c(d, "rankedHuman") + c(d, "rankedCpu"), "ranked bouts");
    bars($("c-races"), list, (d) => c(d, "racesStarted"), "races");
    breakdown($("b-routes"), merge(list, "routes"), { arena: "Arena (/)", classic: "Classic (/classic)", overlay: "Overlay (/overlay)" });
    breakdown($("b-devices"), merge(list, "devices"));
    breakdown($("b-countries"), merge(list, "countries"));
    breakdown($("b-referrers"), merge(list, "referrers"));
    table(list);
  }

  load();
})();
