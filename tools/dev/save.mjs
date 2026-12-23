// Saves pictures posted by the pages in tools/dev:  node tools/dev/save.mjs <folder>
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
createServer((q, s) => {
  s.setHeader("Access-Control-Allow-Origin", "*");
  const name = /^\/([a-z0-9-]+\.(webp|jpg|png|env))$/.exec(q.url ?? "")?.[1], parts = [];
  if (q.method !== "POST" || !name) { s.end(); return; }
  q.on("data", (d) => parts.push(d)).on("end", () => { writeFileSync(join(process.argv[2], name), Buffer.concat(parts)); s.end("ok"); });
}).listen(5199, "127.0.0.1");
