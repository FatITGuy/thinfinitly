// Browser end-to-end test + screenshots against the LOCAL deployment.
//
// Sign-in note: the real local Internet Identity popup is opened and checked, but creating a
// passkey inside II can't be automated headlessly. For the signed-in steps we therefore load a
// real delegation chain into the app's auth storage (the same thing II hands back after sign-in),
// rooted in a throwaway in-memory test key. Every backend call, vetKD derivation and file
// encryption below is real.
import { chromium } from "playwright-core";
import { Ed25519KeyIdentity, DelegationChain } from "@dfinity/identity";
import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";

const ROOT = new URL("..", import.meta.url).pathname;
const SHOTS = join(ROOT, "screenshots");
const TMP = "/tmp/thinfinitly-ui"; rmSync(TMP, { recursive: true, force: true }); mkdirSync(TMP, { recursive: true }); mkdirSync(SHOTS, { recursive: true });
const icp = (args) => execSync(`icp ${args}`, { cwd: ROOT, env: { ...process.env, PATH: `${process.env.HOME}/.local/bin:${process.env.PATH}` } }).toString();
const idOf = (name) => icp(`canister status ${name} -e local`).match(/[a-z0-9]{5}(-[a-z0-9]{5}){3}-cai/)[0];
const FE = process.env.FRONTEND_URL || `http://${idOf("frontend")}.localhost:8000/`;
const results = []; const ok = (m) => { results.push(m); console.log("  PASS ", m); };

async function delegationFor(root) {
  const session = Ed25519KeyIdentity.generate();
  const chain = await DelegationChain.create(root, session.getPublicKey(), new Date(Date.now() + 8 * 3600e3));
  return { identity: JSON.stringify(session.toJSON()), delegation: JSON.stringify(chain.toJSON()) };
}
async function signedInContext(browser, opts, root) {
  const ctx = await browser.newContext({ ...opts, acceptDownloads: true });
  const p = await ctx.newPage();
  await p.goto(new URL("favicon-32.png", FE).href);
  const store = await delegationFor(root);
  await p.evaluate(async (s) => {
    await new Promise((res, rej) => {
      const r = indexedDB.open("auth-client-db", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("ic-keyval");
      r.onsuccess = () => { const tx = r.result.transaction("ic-keyval", "readwrite"); const st = tx.objectStore("ic-keyval");
        st.put(s.identity, "identity"); st.put(s.delegation, "delegation"); tx.oncomplete = () => { r.result.close(); res(); }; tx.onerror = rej; };
      r.onerror = rej;
    });
  }, store);
  return { ctx, page: p };
}
const settle = (p, ms = 2600) => p.waitForTimeout(ms);
const statusText = (p) => p.locator("#status").innerText();
async function waitStatus(p, re, timeout = 60000) { try { await p.waitForFunction((src) => new RegExp(src, "i").test(document.getElementById("status").textContent), re.source, { timeout }); } catch (e) { console.log("   status was:", await statusText(p)); await p.screenshot({ path: "/tmp/thinfinitly-ui/fail.png" }); throw e; } }

function makeFile(path, size) { const b = Buffer.alloc(size); for (let o = 0; o < size; o += 65536) crypto.getRandomValues(b.subarray(o, Math.min(size, o + 65536))); writeFileSync(path, b); return b; }

const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome" });
const userA = Ed25519KeyIdentity.generate(), userB = Ed25519KeyIdentity.generate();

for (const [label, opts, fileSize] of [
  ["desktop", { viewport: { width: 1440, height: 900 } }, Number(process.env.DESKTOP_FILE_BYTES || 48 * 1024 * 1024 + 123)],
  ["mobile", { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, 2 * 1024 * 1024 + 7],
]) {
  console.log(`\n[${label}] ${FE}`);
  // 1. signed out
  {
    const ctx = await browser.newContext(opts); const p = await ctx.newPage();
    const errs = []; p.on("pageerror", (e) => errs.push(e.message)); p.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); });
    await p.goto(FE); await settle(p, 2200);
    assert.equal(await p.locator("#lock").getAttribute("data-shackle"), "closed");
    await p.screenshot({ path: join(SHOTS, `${label}-1-signed-out.png`), fullPage: false });
    await p.screenshot({ path: join(SHOTS, `${label}-1b-signed-out-full-page.png`), fullPage: true });
    await p.locator(".footer").screenshot({ path: join(SHOTS, `${label}-1c-footer.png`) });
    assert.match(await p.locator(".brand-by").innerText(), /by DiceCo Technologies/i);
    assert.ok(await p.locator(".foot-logo").evaluate((img) => img.complete && img.naturalWidth > 0), "footer logo loads");
    assert.equal(await p.locator('.footer a[href="https://icp.diceco.io"]').count() >= 1, true);
    assert.ok(await p.locator("#bg-video source").count() >= 1, "background video should load");
    // tapping the closed lock opens Internet Identity
    const popP = ctx.waitForEvent("page");
    await p.click("#lock-button");
    const pop = await popP; await pop.waitForLoadState(); await pop.waitForTimeout(2500);
    assert.match(pop.url(), /id\.ai\.localhost:8000\/#authorize/);
    assert.equal(await p.locator("#account").evaluate((e) => getComputedStyle(e).animationName), "swingShingleSideways", "sign-in shingle swings while signed out");
    assert.ok(await p.locator("#connect-arrow").evaluate((e) => e.classList.contains("show")), "tapping the locked lock shows the sign-in arrow");
    if (label === "desktop") { await p.waitForTimeout(500); await p.screenshot({ path: join(SHOTS, "desktop-1d-signin-arrow.png") }); }
    if (label === "desktop") await pop.screenshot({ path: join(SHOTS, "desktop-0-local-ii-popup.png") });
    ok(`${label}: signed-out view; sign-in shingle swings; tapping the lock shows the "Sign in to unlock" arrow and opens local Internet Identity (${pop.url()})`);
    await pop.close();
    assert.deepEqual(errs.filter((e) => !/favicon|404/.test(e)), [], "no console errors / CSP violations");
    ok(`${label}: no console errors or CSP violations`);
    await ctx.close();
  }
  // 2. signed in as A
  const { ctx, page: p } = await signedInContext(browser, opts, userA);
  const errs = []; p.on("pageerror", (e) => errs.push(e.message)); p.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); });
  await p.goto(FE);
  await waitStatus(p, /Welcome back/);
  await settle(p, 2800);
  assert.equal(await p.locator("#lock").getAttribute("data-menu"), "shown");
  assert.equal(await p.locator("#lock").getAttribute("data-shackle"), "open");
  assert.ok(await p.locator("#account").evaluate((e) => e.classList.contains("flipped") && !e.classList.contains("swing")), "shingle flipped to signed-in, no swing");
  await p.screenshot({ path: join(SHOTS, `${label}-2-signed-in.png`) });
  ok(`${label}: signed in as ${userA.getPrincipal().toText().slice(0, 11)}…, shingle flipped, lock open with ENCRYPT/DECRYPT tags`);

  // tapping the open lock closes it (original choreography), tags stop working; tapping again reopens
  await p.dispatchEvent("#lock-button", "click");
  assert.equal(await p.locator("#lock").getAttribute("data-shackle"), "closed");
  assert.equal(await p.locator("#tag-encrypt").evaluate((e) => getComputedStyle(e).pointerEvents), "none");
  await p.waitForTimeout(3600);
  assert.equal(await p.locator(".shackle img").evaluate((e) => getComputedStyle(e).transform), "none", "shackle fully closed after 3.5 s");
  await p.dispatchEvent("#lock-button", "click"); await settle(p, 2900);
  assert.equal(await p.locator("#lock").getAttribute("data-shackle"), "open");
  ok(`${label}: tapping the lock toggles it shut (shackle closes after the 2.5 s pause) and open again`);

  // keyboard: tags are focusable buttons, Enter opens the drop zone
  await p.focus("#tag-encrypt"); await p.keyboard.press("Enter");
  await p.locator("#panel").waitFor({ state: "visible" });
  assert.match(await p.locator("#panel-title").innerText(), /Encrypt/);
  ok(`${label}: ENCRYPT tag is a real button (keyboard Enter opens the drop zone)`);
  await waitStatus(p, /key is ready/);

  // 3. encrypt
  const plainPath = join(TMP, `${label}-holiday-photos.zip`);
  const plain = makeFile(plainPath, fileSize);
  await p.setInputFiles("#file", plainPath);
  if (label === "desktop") {
    await p.locator("#progress-wrap").waitFor({ state: "visible" });
    await p.waitForFunction(() => document.getElementById("progress").value >= 25, null, { timeout: 30000 }).catch(() => {});
    await p.screenshot({ path: join(SHOTS, `${label}-3a-mid-encrypt.png`) });
  }
  await waitStatus(p, /Locked!/, 120000);
  await settle(p, 3800);
  assert.equal(await p.locator("#lock").getAttribute("data-shackle"), "closed");
  assert.ok(await p.locator("#result").isVisible(), "result stays visible while the lock closes");
  await p.screenshot({ path: join(SHOTS, `${label}-3-encrypted-lock-closed.png`) });
  let dl = p.waitForEvent("download"); await p.click("#download"); let d = await dl;
  const thinPath = join(TMP, d.suggestedFilename()); await d.saveAs(thinPath);
  assert.equal(d.suggestedFilename(), `${label}-holiday-photos.zip.thin`);
  const thin = readFileSync(thinPath);
  assert.equal(thin.subarray(0, 4).toString(), "THIN");
  ok(`${label}: encrypted ${plain.length} B -> ${d.suggestedFilename()} (${thin.length} B); lock closed with the original close sequence`);

  // 4. decrypt
  await p.click("#btn-decrypt");
  await p.setInputFiles("#file", thinPath);
  await waitStatus(p, /Unlocked!/, 120000);
  await settle(p, 1400);
  assert.equal(await p.locator("#lock").getAttribute("data-shackle"), "open");
  await p.screenshot({ path: join(SHOTS, `${label}-4-decrypted-lock-open.png`) });
  dl = p.waitForEvent("download"); await p.click("#download"); d = await dl;
  const backPath = join(TMP, `back-${d.suggestedFilename()}`); await d.saveAs(backPath);
  const back = readFileSync(backPath);
  assert.equal(d.suggestedFilename(), `${label}-holiday-photos.zip`);
  assert.ok(back.equals(plain), "decrypted bytes must match the original");
  ok(`${label}: decrypted in the browser; ${back.length} B byte-identical to the original, name restored; shackle opened`);
  assert.deepEqual(errs, [], "no console errors");
  await ctx.close();

  // 5. a different user can't open it
  {
    const { ctx: c2, page: p2 } = await signedInContext(browser, opts, userB);
    await p2.goto(FE); await waitStatus(p2, /Welcome back/); await settle(p2, 2600);
    await p2.click("#btn-decrypt");
    await p2.setInputFiles("#file", thinPath);
    await waitStatus(p2, /different Internet Identity/, 60000);
    if (label === "desktop") await p2.screenshot({ path: join(SHOTS, `${label}-5-other-user-denied.png`) });
    ok(`${label}: a different principal is refused: "${await statusText(p2)}"`);
    await c2.close();
  }
}

// 6. reduced motion: no video, poster only
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const p = await ctx.newPage(); await p.goto(FE); await p.waitForTimeout(1200);
  assert.equal(await p.locator("#bg-video").count(), 0);
  assert.equal(await p.locator("#account").evaluate((e) => getComputedStyle(e).animationName), "none", "no endless swing");
  assert.equal(await p.locator(".rod-left").evaluate((e) => getComputedStyle(e).transitionDuration), "1.55s", "lock animation shortened (6.2 s x 0.25), not removed");
  ok("prefers-reduced-motion: video removed, no swinging; lock choreography kept but 4x faster");
  await ctx.close();
}
await browser.close();
console.log(`\nALL ${results.length} UI CHECKS PASSED. Screenshots in ${SHOTS}`);
