// Read-only mainnet smoke test: page loads on both gateway hosts with no console/CSP errors, and the
// sign-in button opens Internet Identity (no sign-in is completed, so no vetKD cycles are spent).
import { chromium } from "playwright-core";
const F = "5nq5n-ayaaa-aaaam-qjtta-cai";
const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome" });
for (const host of [`https://${F}.icp0.io/`, `https://${F}.icp.net/`]) {
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await ctx.newPage(); const errs = [];
  p.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); }); p.on("pageerror", (e) => errs.push(e.message));
  await p.goto(host); await p.waitForTimeout(3500);
  const tag = host.includes("icp0") ? "icp0" : "icpnet";
  await p.screenshot({ path: `/workspace/thinfinitly-icp/screenshots/mainnet-${tag}-signed-out.png` });
  const popP = ctx.waitForEvent("page"); await p.click("#signin-main"); const pop = await popP;
  await pop.waitForLoadState(); await pop.waitForTimeout(6000);
  await pop.screenshot({ path: `/tmp/v2/ii-${tag}.png` });
  const text = (await pop.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 300);
  console.log(host, "| errors:", JSON.stringify(errs), "| status:", await p.locator("#status").innerText(), "| II:", pop.url(), "|", text);
  await ctx.close();
}
await b.close();
