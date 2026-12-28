// Side-by-side animation capture: ORIGINAL static site vs the NEW build (local deployment).
// Captures the lock at fixed times after the open tap and the close tap, plus a video of each open.
import { chromium } from "playwright-core";
import { Ed25519KeyIdentity, DelegationChain } from "@dfinity/identity";
import { execSync } from "node:child_process";
import { mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const OUT = join(ROOT, "screenshots/anim-compare"); mkdirSync(OUT, { recursive: true });
const ORIG = process.env.ORIG_URL || "http://127.0.0.1:8099/index.html";
const icp = (a) => execSync(`icp ${a}`, { cwd: ROOT, env: { ...process.env, PATH: `${process.env.HOME}/.local/bin:${process.env.PATH}` } }).toString();
const FE = process.env.FRONTEND_URL || `http://${icp("canister status frontend -e local").match(/[a-z0-9]{5}(-[a-z0-9]{5}){3}-cai/)[0]}.localhost:8000/`;
const TIMES = (process.env.TIMES || "0,300,800,1500,2500,4000,6500").split(",").map(Number);
const VIEW = { width: 1440, height: 940 };
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome" });
const root = Ed25519KeyIdentity.generate();
const noVideo = (ctx) => ctx.route(/\.(mp4|webm)(\?|$)/, (r) => r.abort());

async function origPage(ctx) {
  const p = await ctx.newPage(); await p.goto(ORIG); await p.waitForTimeout(800);
  await p.dispatchEvent("#wallet-button", "click"); await p.waitForTimeout(1000); // "connect"
  const clip = await p.evaluate(() => { const r = document.getElementById("lock-container").getBoundingClientRect(); return { x: r.x - 75, y: r.y - 70, width: 600, height: 520 }; });
  return { p, clip, tap: () => p.click("#lock-container", { position: { x: 225, y: 150 } }) };
}
async function newPage(ctx) {
  const p = await ctx.newPage();
  await p.goto(new URL("favicon-32.png", FE).href);
  const s = Ed25519KeyIdentity.generate();
  const chain = await DelegationChain.create(root, s.getPublicKey(), new Date(Date.now() + 8 * 3600e3));
  await p.evaluate(async (st) => { await new Promise((res, rej) => { const r = indexedDB.open("auth-client-db", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("ic-keyval");
    r.onsuccess = () => { const tx = r.result.transaction("ic-keyval", "readwrite"); tx.objectStore("ic-keyval").put(st.i, "identity"); tx.objectStore("ic-keyval").put(st.d, "delegation"); tx.oncomplete = () => { r.result.close(); res(); }; tx.onerror = rej; };
    r.onerror = rej; }); }, { i: JSON.stringify(s.toJSON()), d: JSON.stringify(chain.toJSON()) });
  await p.goto(FE);
  await p.waitForFunction(() => document.getElementById("lock").classList.contains("open"), null, { timeout: 30000 });
  await p.waitForTimeout(3000);
  await p.dispatchEvent("#lock-button", "click"); // close, start from a fully locked lock
  await p.waitForTimeout(7000);
  const clip = await p.evaluate(() => { const r = document.querySelector(".lock-stage").getBoundingClientRect(); return { x: r.x, y: r.y - 70, width: r.width, height: r.height + 70 }; });
  return { p, clip, tap: () => p.dispatchEvent("#lock-button", "click") };
}

async function capture(kind, make, phase) {
  for (const t of TIMES) {
    const ctx = await browser.newContext({ viewport: VIEW }); await noVideo(ctx);
    const { p, clip, tap } = await make(ctx);
    if (phase === "close") { await tap(); await p.waitForTimeout(3500); }
    await tap(); await p.waitForTimeout(t);
    await p.screenshot({ path: join(OUT, `${phase}-${kind}-${String(t).padStart(4, "0")}ms.png`), clip });
    await ctx.close();
  }
  console.log(`captured ${kind} ${phase}`);
}
async function video(kind, make) {
  const dir = `/tmp/anim-vid-${kind}`; rmSync(dir, { recursive: true, force: true });
  const ctx = await browser.newContext({ viewport: VIEW, recordVideo: { dir, size: VIEW } }); await noVideo(ctx);
  const t0 = Date.now();
  const { p, clip, tap } = await make(ctx);
  const at = (Date.now() - t0) / 1000;
  await tap(); await p.waitForTimeout(4500);   // open
  await tap(); await p.waitForTimeout(7000);   // close (rods take 6.2 s to tuck back in)
  await ctx.close();
  const f = join(dir, readdirSync(dir)[0]);
  const c = `${Math.round(clip.width)}:${Math.round(clip.height)}:${Math.round(clip.x)}:${Math.round(clip.y)}`;
  execSync(`ffmpeg -y -loglevel error -ss ${Math.max(0, at - 0.5).toFixed(2)} -i ${f} -t 12 -vf "crop=${c},scale=600:-2,fps=30" -c:v libx264 -pix_fmt yuv420p -movflags +faststart ${join(ROOT, "screenshots", `anim-${kind}.mp4`)}`);
  console.log(`video ${kind} (tap at ${at.toFixed(2)}s)`);
}

const which = process.env.ONLY || "all";
for (const [kind, make] of [["orig", origPage], ["new", newPage]]) {
  if (which !== "all" && which !== kind) continue;
  if (!process.env.NO_FRAMES) { await capture(kind, make, "open"); await capture(kind, make, "close"); }
  if (!process.env.NO_VIDEO) await video(kind, make);
}
await browser.close();
