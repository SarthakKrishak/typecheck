// Paste-in helpers to measure stalls (longtasks) and frame times on the real pages.
window.lt = []; new PerformanceObserver((l) => l.getEntries().forEach((e) => lt.push([Math.round(e.startTime), Math.round(e.duration)]))).observe({ type: "longtask", buffered: true });
window.w = async (f, ms) => { const s = performance.now(); while (!f() && performance.now() - s < ms) await new Promise((r) => setTimeout(r, 30)); return Math.round(performance.now() - s); };
window.B = (re) => [...document.querySelectorAll("button")].find((b) => re.test(b.textContent));
window.fr = async (n) => { const f = []; let l = performance.now(); const s = l; await new Promise((r) => { const g = (t) => { f.push(t - l); l = t; if (f.length < n && performance.now() - s < 6000) requestAnimationFrame(g); else r(); }; requestAnimationFrame(g); }); f.shift(); f.sort((a, b) => a - b); return `n${f.length} med ${f[f.length >> 1].toFixed(1)} p95 ${f[Math.floor(f.length * 0.95)].toFixed(1)} max ${f.at(-1).toFixed(0)}`; };
