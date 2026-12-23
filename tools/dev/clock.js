// Test helper: a clock the page can be frozen on, and frames that run even when the window is covered.
(() => {
  // Timers from a worker keep their pace when the window is covered.
  const wk = new Worker(URL.createObjectURL(new Blob(["onmessage=e=>setTimeout(()=>postMessage(e.data[0]),e.data[1])"]))), due = new Map(); let id = 0;
  wk.onmessage = (e) => { const f = due.get(e.data); due.delete(e.data); f?.(); };
  const setTimeout = (f, ms) => { due.set(++id, f); wk.postMessage([id, ms]); return id; }, clearTimeout = (i) => due.delete(i);
  const real = performance.now.bind(performance); let at = real(), base = at, run = true;
  const now = () => (run ? base + real() - at : base);
  performance.now = now;
  window.requestAnimationFrame = (f) => setTimeout(() => f(now()), 16); window.cancelAnimationFrame = clearTimeout;
  window.freeze = () => { base = now(); run = false; }; window.thaw = () => { if (run) return; at = real(); run = true; };
  window.until = async (f, ms = 20000) => { const s = real(); while (!f() && real() - s < ms) await new Promise((r) => setTimeout(r, 15)); return !!f(); };
  window.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  window.btn = (re) => [...document.querySelectorAll("button")].find((b) => re.test(b.textContent));
  // Stop time `ms` after `f` becomes true, with every animation settled.
  window.at = async (f, ms = 0) => { thaw(); const ok = await until(f); await sleep(ms); freeze(); await sleep(60); document.getAnimations().forEach((a) => { try { a.finish(); } catch { a.pause(); } }); return ok; };
  window.put = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, v); el.dispatchEvent(new Event("input", { bubbles: true })); };
  // Type the current word (or a wrong one) and press space.
  window.word = (ok = true) => { const w = [...document.querySelectorAll(".a-word.current .a-ch:not(.a-cur-end)")].map((x) => x.textContent).join(""); put(document.querySelector(".a-typebox input"), (ok ? w : "zz" + w) + " "); return w; };
  window.errs = []; addEventListener("error", (e) => errs.push(e.message)); addEventListener("unhandledrejection", (e) => errs.push(String(e.reason)));
})();
