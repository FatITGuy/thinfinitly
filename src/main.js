// Thinfinitly frontend.
import { HttpAgent } from "@dfinity/agent";
import { AuthClient } from "@dfinity/auth-client";
import { backendActor, getUserRootKey, PRODUCTION_BACKEND_CANISTER_ID } from "./vetkey-client.js";
import { encryptBlob, decryptBlob, lockedName, ThinError } from "./thin-format.js";

const cfg = window.THIN_CONFIG || {};
const isLocalDev = cfg.network === "local"
  && cfg.fetchRootKey === true
  && (window.location.hostname === "localhost" || window.location.hostname.endsWith(".localhost"));

const $ = (id) => document.getElementById(id);
const els = {
  body: document.body, lock: $("lock"), lockBtn: $("lock-button"), status: $("status"),
  signinTop: $("signin-top"), signinMain: $("signin-main"), signout: $("signout"), pill: $("account-pill"), who: $("who"),
  outActions: $("signed-out-actions"), inActions: $("signed-in-actions"),
  btnEnc: $("btn-encrypt"), btnDec: $("btn-decrypt"), tagEnc: $("tag-encrypt"), tagDec: $("tag-decrypt"),
  panel: $("panel"), panelTitle: $("panel-title"), panelHelp: $("panel-help"), panelClose: $("panel-close"),
  drop: $("drop"), dropLabel: $("drop-label"), pick: $("pick"), file: $("file"),
  progWrap: $("progress-wrap"), progLabel: $("progress-label"), prog: $("progress"),
  result: $("result"), resultText: $("result-text"), download: $("download"), again: $("again"),
  video: $("bg-video"), account: $("account"), arrow: $("connect-arrow"),
};

const reducedMotion = typeof window.matchMedia === "function"
  ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
  : false;
const state = {
  auth: null, identity: null, principal: null, actor: null,
  rootKey: null, rootKeyPrincipal: null, keyPromise: null,
  mode: "encrypt", busy: false, working: false, url: null,
};

// ---------- status ----------
function say(text, kind = "") {
  els.status.textContent = text;
  els.status.className = "status" + (kind ? " " + kind : "");
}

// ---------- background video ----------
function playVideo(v) {
  // Minimal headless DOM engines can omit HTMLMediaElement.play, or return undefined
  // instead of a Promise. Either case must not throw into the landing-page error banner.
  try {
    if (!v || typeof v.play !== "function") return;
    const p = v.play();
    if (p && typeof p.catch === "function") p.catch(() => {});
  } catch {}
}

function startBackground() {
  const v = els.video;
  if (!v) return;
  const saveData = navigator.connection && navigator.connection.saveData;
  if (reducedMotion || saveData) { try { v.remove(); } catch {} return; }
  try {
    for (const [src, type] of [["media/bg-loop.webm", "video/webm"], ["media/bg-loop.mp4", "video/mp4"]]) {
      const s = document.createElement("source"); s.src = src; s.type = type; v.appendChild(s);
    }
    v.preload = "auto";
    try { if (typeof v.load === "function") v.load(); } catch {}
    playVideo(v);
  } catch {}
  // Easy on batteries: stop moving after 3 minutes, and pause while the tab is hidden.
  setTimeout(() => { try { if (typeof v.pause === "function") v.pause(); } catch {} }, 180000);
  let frozen = false; setTimeout(() => { frozen = true; }, 180000);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { try { if (typeof v.pause === "function") v.pause(); } catch {} }
    else if (!frozen) playVideo(v);
  });
}

// ---------- lock animation (the original InfinitLy choreography) ----------
// Timings mirror the original index.html: keyhole turns at once, then 300 ms later the clasp
// opens, the rods slide and the ENCRYPT/DECRYPT eyes swing down (all CSS, see styles.css).
// Reduced-motion users get the same sequence at a quarter of the time (CSS --t: .25).
const T = reducedMotion ? 0.25 : 1;
const wait = (ms) => new Promise((r) => setTimeout(r, ms * T));
function restart(el, cls) { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); }
function pulseLetters() { restart(els.lock.querySelector(".letter-l"), "pulse"); restart(els.lock.querySelector(".letter-y"), "pulse"); }
const lockAnim = { open: false, timer: null };
const isLockOpen = () => lockAnim.open;

function setLockOpenClasses(open) {
  els.lock.querySelector(".shackle").classList.toggle("open", open);
  els.lock.classList.toggle("open", open);
  els.lock.dataset.shackle = open ? "open" : "closed";
  els.lock.dataset.menu = open ? "shown" : "hidden";
  for (const t of [els.tagEnc, els.tagDec]) t.tabIndex = open ? 0 : -1;
}
async function openLock() {
  if (lockAnim.open) return;
  lockAnim.open = true;
  clearTimeout(lockAnim.timer);
  const kh = els.lock.querySelector(".keyhole");
  kh.classList.remove("turn-back"); restart(kh, "turn-right");
  await new Promise((r) => { lockAnim.timer = setTimeout(() => { setLockOpenClasses(true); pulseLetters(); r(); }, 300 * T); });
}
async function closeLock({ keepPanel = false, pulse = true } = {}) {
  if (!lockAnim.open) return;
  lockAnim.open = false;
  clearTimeout(lockAnim.timer);
  setLockOpenClasses(false);
  if (!keepPanel) closePanel();
  await new Promise((r) => { lockAnim.timer = setTimeout(() => {
    const kh = els.lock.querySelector(".keyhole");
    kh.classList.remove("turn-right"); restart(kh, "turn-back");
    if (pulse) pulseLetters();
    r();
  }, 300 * T); });
}
function showArrow(show) { els.arrow.classList.toggle("show", show); }
function flipAccount(signedIn) {
  els.account.classList.toggle("flipped", signedIn);
  els.account.classList.toggle("swing", !signedIn);
  const front = els.signinTop, back = els.pill;
  front.inert = signedIn; front.setAttribute("aria-hidden", String(signedIn));
  back.inert = !signedIn; back.setAttribute("aria-hidden", String(!signedIn));
}
function setBusy(b) { state.busy = b; els.lock.classList.toggle("busy", b); }

// ---------- auth ----------
const shortP = (p) => { const t = p.toText(); return t.length > 16 ? `${t.slice(0, 5)}…${t.slice(-3)}` : t; };

function clearSessionState() {
  state.identity = state.principal = state.actor = state.rootKey = state.rootKeyPrincipal = state.keyPromise = null;
}

async function makeAgent(identity) {
  const agent = await HttpAgent.create({ host: cfg.host, identity, shouldFetchRootKey: isLocalDev });
  return agent;
}

function loginOptions() {
  const o = {
    identityProvider: cfg.identityProvider,
    maxTimeToLive: BigInt(8) * BigInt(3_600_000_000_000), // 8 hours
    windowOpenerFeatures: "toolbar=0,location=0,menubar=0,width=500,height=720,left=100,top=60",
  };
  // Pinned before launch: every origin must derive principals from the same canonical origin,
  // otherwise the same person gets a different key (and can't open their files).
  if (cfg.derivationOrigin && window.location.origin !== cfg.derivationOrigin) o.derivationOrigin = cfg.derivationOrigin;
  return o;
}

/**
 * Verifies the active Internet Identity session before deriving a key or encrypting/decrypting.
 * Fails closed if browser storage cannot be read, the session expired, or the principal changed.
 */
async function verifyActiveSession() {
  if (!state.auth || !state.principal) {
    throw new Error("Your sign-in session is no longer active. Please sign in again.");
  }
  let authed;
  try {
    authed = await state.auth.isAuthenticated();
  } catch {
    state.rootKey = state.rootKeyPrincipal = state.keyPromise = null;
    throw new Error("Couldn't verify your sign-in session in browser storage. Stopping for safety. Please sign in again.");
  }
  if (!authed) {
    state.rootKey = state.rootKeyPrincipal = state.keyPromise = null;
    throw new Error("Your sign-in session expired. Please sign in again.");
  }
  const currentPrincipal = state.auth.getIdentity().getPrincipal();
  if (!currentPrincipal || currentPrincipal.isAnonymous()) {
    state.rootKey = state.rootKeyPrincipal = state.keyPromise = null;
    throw new Error("Sign-in state is invalid (anonymous identity). Stopping for safety. Please sign in again.");
  }
  if (currentPrincipal.toText() !== state.principal.toText()) {
    state.rootKey = state.rootKeyPrincipal = state.keyPromise = null;
    throw new Error("Your signed-in Internet Identity changed. Stopping so we never use the wrong key. Please refresh and sign in again.");
  }
  if (state.rootKey && state.rootKeyPrincipal !== state.principal.toText()) {
    state.rootKey = state.rootKeyPrincipal = state.keyPromise = null;
    throw new Error("Cached key did not match your signed-in identity. Stopping for safety. Please sign in again.");
  }
}

async function signIn() {
  if (state.signingIn || state.principal) return;
  if (!state.auth) {
    // Startup could not open browser storage (IndexedDB blocked or unavailable). Try once more on demand.
    try {
      state.auth = await AuthClient.create({ idleOptions: { disableIdle: true } });
    } catch (e) {
      console.warn("AuthClient init skipped:", e);
      state.auth = null;
      say("Browser storage is blocked, so sign-in cannot start. Enable site storage and try again.", "error");
      return;
    }
  }
  state.signingIn = true;
  say("Opening Internet Identity…");
  try {
    await new Promise((resolve, reject) => state.auth.login({ ...loginOptions(), onSuccess: resolve, onError: (e) => reject(new Error(e || "Sign-in was cancelled.")) }));
    await onSignedIn(true);
  } catch (e) {
    clearSessionState();
    say(friendly(e, "Sign-in didn't finish. Tap the lock to try again."), "error");
  } finally { state.signingIn = false; }
}

async function onSignedIn(fetchKeyNow) {
  const identity = state.auth.getIdentity();
  const principal = identity && identity.getPrincipal();
  if (!principal || principal.isAnonymous()) {
    clearSessionState();
    throw new Error("Sign-in returned an anonymous identity. Stopping for safety.");
  }
  const expectedBackend = isLocalDev ? cfg.backendCanisterId : PRODUCTION_BACKEND_CANISTER_ID;
  if (!expectedBackend || (!isLocalDev && cfg.backendCanisterId !== PRODUCTION_BACKEND_CANISTER_ID)) {
    clearSessionState();
    throw new Error("Unexpected key service canister ID. Stopping for safety.");
  }
  state.identity = identity;
  state.principal = principal;
  state.rootKey = null;
  state.rootKeyPrincipal = null;
  state.keyPromise = null;
  const agent = await makeAgent(state.identity);
  state.actor = backendActor(agent, expectedBackend);
  els.body.classList.replace("signed-out", "signed-in");
  showArrow(false); flipAccount(true);
  els.who.textContent = shortP(state.principal); els.who.title = state.principal.toText();
  els.outActions.hidden = true; els.inActions.hidden = false;
  els.lockBtn.setAttribute("aria-label", "Your lock. Tap to open or close it.");
  if (fetchKeyNow) await wait(800); // let the sign-in shingle finish flipping, then unlock
  await openLock();
  if (fetchKeyNow) { try { await ensureKey(); } catch { /* message already shown */ } }
  else say("Welcome back! Pick Encrypt or Decrypt.", "ok");
}

async function ensureKey() {
  await verifyActiveSession();
  if (state.rootKey && state.rootKeyPrincipal === state.principal.toText()) return state.rootKey;
  if (!state.keyPromise) {
    const boundPrincipal = state.principal;
    const boundPrincipalText = boundPrincipal.toText();
    const expectedBackend = isLocalDev ? cfg.backendCanisterId : PRODUCTION_BACKEND_CANISTER_ID;
    setBusy(true);
    say("Getting your personal key from The Internet Computer…");
    state.keyPromise = getUserRootKey({
      actor: state.actor,
      principal: boundPrincipal,
      canisterId: expectedBackend,
      allowUnverifiedLocal: isLocalDev,
    }).then((k) => {
      if (!state.principal || state.principal.toText() !== boundPrincipalText) {
        throw new Error("Your signed-in Internet Identity changed while fetching your key. Stopping for safety.");
      }
      state.rootKey = k;
      state.rootKeyPrincipal = boundPrincipalText;
      say("Your key is ready. Pick Encrypt or Decrypt.", "ok");
      return k;
    }).catch((e) => {
      state.keyPromise = null;
      state.rootKey = null;
      state.rootKeyPrincipal = null;
      say(friendly(e, "Couldn't get your key. Please try again."), "error");
      throw e;
    }).finally(() => setBusy(false));
  }
  return state.keyPromise;
}

async function signOut() {
  try { if (state.auth) await state.auth.logout(); } catch {}
  clearSessionState();
  closePanel();
  els.body.classList.replace("signed-in", "signed-out");
  flipAccount(false);
  els.outActions.hidden = false; els.inActions.hidden = true;
  els.lockBtn.setAttribute("aria-label", "Sign in with Internet Identity");
  showArrow(true);
  await closeLock({ pulse: false });
  say("Signed out. Your key is gone from this page. Tap the lock to sign in again.");
}

// ---------- panel ----------
function openPanel(mode) {
  if (!state.principal) return signIn();
  state.mode = mode;
  resetPanel();
  const enc = mode === "encrypt";
  els.panelTitle.textContent = enc ? "Encrypt a file" : "Decrypt a .thin file";
  els.panelHelp.innerHTML = enc
    ? "Pick any file. You'll get a locked copy ending in <b>.thin</b>. Your original stays where it is."
    : "Pick a <b>.thin</b> file you locked with this Internet Identity. You'll get your original file back.";
  els.dropLabel.textContent = enc ? "Drop a file here" : "Drop a .thin file here";
  els.file.accept = enc ? "" : ".thin,application/x-thinfinitly";
  const wasHidden = els.panel.hidden;
  els.panel.hidden = false;
  if (wasHidden) { els.panel.classList.remove("visible"); void els.panel.offsetWidth; }
  els.panel.classList.add("visible");
  openLock();
  els.panel.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "nearest" });
  els.pick.focus({ preventScroll: true });
  ensureKey().catch(() => {});
}
function resetPanel() {
  els.drop.hidden = false; els.progWrap.hidden = true; els.result.hidden = true; els.prog.value = 0; els.file.value = "";
  if (state.url) { URL.revokeObjectURL(state.url); state.url = null; }
}
function closePanel() { els.panel.classList.remove("visible"); els.panel.hidden = true; resetPanel(); }

async function handleFile(file) {
  if (!file || state.working) return;
  state.working = true;
  const enc = state.mode === "encrypt";
  let rootKey;
  try {
    rootKey = await ensureKey();
    await verifyActiveSession();
  } catch (e) {
    say(friendly(e, "Couldn't verify your sign-in session. Please sign in again."), "error");
    state.working = false;
    return;
  }
  setBusy(true);
  els.drop.hidden = true; els.result.hidden = true; els.progWrap.hidden = false;
  els.progLabel.textContent = enc ? `Locking “${file.name}”…` : `Unlocking “${file.name}”…`;
  say(enc ? "Locking your file…" : "Unlocking your file…");
  const onProgress = (done, total) => { els.prog.value = total ? Math.round((done / total) * 100) : 100; };
  try {
    let out, name;
    if (enc) {
      out = await encryptBlob(rootKey, file, { name: file.name, type: file.type }, onProgress);
      name = lockedName(file.name);
      closeLock({ keepPanel: true });
      say("Locked! Open it by signing in with the same Internet Identity.", "ok");
      els.resultText.textContent = `“${name}” is ready (${fmtSize(out.size)}). Save it anywhere.`;
      els.download.textContent = "Save locked file";
    } else {
      const res = await decryptBlob(rootKey, file, onProgress);
      out = res.blob; name = res.name;
      openLock();
      say("Unlocked! Here's your file.", "ok");
      els.resultText.textContent = `“${name}” is unlocked (${fmtSize(res.size)}).`;
      els.download.textContent = "Save your file";
    }
    state.url = URL.createObjectURL(out);
    els.download.href = state.url; els.download.download = name;
    els.progWrap.hidden = true; els.result.hidden = false;
    els.download.focus();
  } catch (e) {
    els.progWrap.hidden = true; els.drop.hidden = false;
    say(friendly(e, enc ? "Something went wrong while locking. Please try again." : "Couldn't unlock that file."), "error");
  } finally { setBusy(false); state.working = false; }
}

function fmtSize(n) {
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

function friendly(e, fallback) {
  if (e instanceof ThinError) return e.message;
  const m = String(e && e.message || "");
  if (/limit|busy today|sign in|Stopping for safety|Stopping so we never|session|public key|verification|canister ID/i.test(m) && m.length < 220) return m;
  if (/cancel|UserInterrupt|closed/i.test(m)) return "Sign-in was cancelled. Tap the lock to try again.";
  console.warn(e);
  return fallback;
}

// ---------- wire up ----------
function wire() {
  // Same as the original: signed out, tapping the lock points you at the sign-in shingle
  // (and opens Internet Identity); signed in, it toggles the lock open and closed.
  els.lockBtn.addEventListener("click", () => {
    if (!state.principal) { showArrow(true); signIn(); return; }
    if (isLockOpen()) { closeLock(); say("Locked up. Tap the lock to open it again."); }
    else { openLock(); say("Pick ENCRYPT or DECRYPT: tap a tag or a button below.", "ok"); }
  });
  els.signinTop.addEventListener("click", signIn);
  els.signinMain.addEventListener("click", signIn);
  els.signout.addEventListener("click", signOut);
  els.btnEnc.addEventListener("click", () => openPanel("encrypt"));
  els.btnDec.addEventListener("click", () => openPanel("decrypt"));
  // The eyes only work once the lock is open (as in the original).
  els.tagEnc.addEventListener("click", () => { if (isLockOpen()) openPanel("encrypt"); });
  els.tagDec.addEventListener("click", () => { if (isLockOpen()) openPanel("decrypt"); });
  els.panelClose.addEventListener("click", closePanel);
  els.again.addEventListener("click", () => { resetPanel(); els.pick.focus(); });
  els.pick.addEventListener("click", () => els.file.click());
  els.file.addEventListener("change", () => handleFile(els.file.files[0]));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !els.panel.hidden) closePanel(); });
  const d = els.drop;
  ["dragenter", "dragover"].forEach((t) => d.addEventListener(t, (e) => { e.preventDefault(); d.classList.add("over"); }));
  ["dragleave", "drop"].forEach((t) => d.addEventListener(t, (e) => { e.preventDefault(); d.classList.remove("over"); }));
  d.addEventListener("drop", (e) => handleFile(e.dataTransfer.files[0]));
  // Don't let a stray drop navigate away from the page.
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => e.preventDefault());
}

async function main() {
  startBackground();
  wire();
  if (!cfg.backendCanisterId) { say("Setup problem: missing backend canister id.", "error"); return; }
  if (!isLocalDev && cfg.backendCanisterId !== PRODUCTION_BACKEND_CANISTER_ID) {
    say("Setup problem: unexpected backend canister id. Stopping for safety.", "error");
    return;
  }
  // AuthClient.create() opens IndexedDB. Sandboxed or privacy-hardened browsers can block it,
  // so a failure here must not turn into an error banner on the landing page.
  try {
    state.auth = await AuthClient.create({ idleOptions: { disableIdle: true } });
    if (await state.auth.isAuthenticated()) await onSignedIn(false);
  } catch (e) {
    console.warn("AuthClient init skipped:", e);
    state.auth = null;
    clearSessionState();
  }
}

main().catch((e) => { console.error(e); say("Something went wrong loading Thinfinitly. Please refresh.", "error"); });
