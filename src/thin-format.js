// Thinfinitly .thin file format, version 1.
// Pure Web Crypto (works in browsers and Node 20+). No keys ever leave memory.
//
// Key hierarchy
//   vetKey (per user, from ICP vetKD, input = user's principal, context "thinfinitly-v1")
//     -> rootKey = vetKey.deriveSymmetricKey("thinfinitly-v1:file-kek-root", 32)  (imported as non-extractable HKDF key)
//        -> KEK = HKDF-SHA256(rootKey, salt = random 32 bytes per file, info = "thinfinitly-v1:kek")  (AES-256-GCM)
//           -> wraps DEK = fresh random 256-bit AES-GCM key per file
//              -> encrypts metadata (name, type, size) and 1 MiB chunks
//
// Layout (big-endian integers)
//   0   4  magic "THIN"
//   4   1  version = 1
//   5   1  suite   = 1  (vetKD bls12_381_g2 + HKDF-SHA256 + AES-256-GCM)
//   6   2  reserved = 0
//   8   4  chunk size in bytes (1 MiB)
//   12  32 KEK salt
//   44  12 wrap IV
//   56  48 wrapped DEK (32-byte key + 16-byte GCM tag), AAD = bytes 0..56
//   104 8  nonce prefix (random per file)
//   112 4  metadata ciphertext length
//   116 .. metadata ciphertext: AES-GCM(DEK, prefix||FFFFFFFF, JSON{name,type,size}, AAD = SHA256(bytes 0..112) || "meta")
//   then chunks: [u32 ciphertext length][AES-GCM(DEK, prefix||u32 index, plaintext, AAD = H || u32 index || u8 isLast)]
//   The last chunk has isLast = 1 (an empty file is one empty last chunk). Truncation, reordering,
//   tampering, extra trailing data, and the wrong user's key are all detected.

export const MAGIC = new Uint8Array([0x54, 0x48, 0x49, 0x4e]); // "THIN"
export const VERSION = 1;
export const SUITE = 1;
export const CHUNK_SIZE = 1024 * 1024;
export const VETKD_CONTEXT = "thinfinitly-v1";
export const ROOT_DOMAIN = "thinfinitly-v1:file-kek-root";
const KEK_INFO = new TextEncoder().encode("thinfinitly-v1:kek");
const FIXED_LEN = 116;
const META_INDEX = 0xffffffff;
export const MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB (browser memory is the real limit)

const subtle = globalThis.crypto.subtle;
const rand = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));

export class ThinError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/** Turn the user's vetKey (from @dfinity/vetkeys) into a non-extractable root key. */
export async function rootKeyFromVetKey(vetKey) {
  const raw = vetKey.deriveSymmetricKey(ROOT_DOMAIN, 32);
  try { return await rootKeyFromBytes(raw); } finally { raw.fill(0); }
}

export async function rootKeyFromBytes(raw32) {
  if (raw32.length !== 32) throw new Error("root key must be 32 bytes");
  return subtle.importKey("raw", raw32, "HKDF", false, ["deriveKey"]);
}

async function kekFor(rootKey, salt, usage) {
  return subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: KEK_INFO },
    rootKey, { name: "AES-GCM", length: 256 }, false, usage);
}

function nonce(prefix, index) {
  const n = new Uint8Array(12);
  n.set(prefix, 0);
  new DataView(n.buffer).setUint32(8, index >>> 0);
  return n;
}

function chunkAad(h, index, isLast) {
  const a = new Uint8Array(h.length + 5);
  a.set(h, 0);
  const dv = new DataView(a.buffer);
  dv.setUint32(h.length, index >>> 0);
  a[h.length + 4] = isLast ? 1 : 0;
  return a;
}

function concat(...parts) {
  const len = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

const u32 = (v) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v >>> 0); return b; };

async function readSlice(blob, start, end) {
  return new Uint8Array(await blob.slice(start, end).arrayBuffer());
}

/**
 * Encrypt a Blob/File. Returns a Blob in .thin format.
 * @param {CryptoKey} rootKey from rootKeyFromVetKey
 * @param {Blob} blob plaintext
 * @param {{name?: string, type?: string}} info original file name / MIME type (encrypted inside)
 * @param {(done:number,total:number)=>void} [onProgress]
 */
export async function encryptBlob(rootKey, blob, info = {}, onProgress) {
  if (blob.size > MAX_FILE_BYTES) throw new ThinError("too-big", "That file is too big (2 GB max).");
  const salt = rand(32), wrapIv = rand(12), prefix = rand(8);
  const dekRaw = rand(32);
  let dek, wrapped;
  try {
    const kek = await kekFor(rootKey, salt, ["encrypt"]);
    const head0 = new Uint8Array(56);
    head0.set(MAGIC, 0); head0[4] = VERSION; head0[5] = SUITE;
    new DataView(head0.buffer).setUint32(8, CHUNK_SIZE);
    head0.set(salt, 12); head0.set(wrapIv, 44);
    wrapped = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv: wrapIv, additionalData: head0 }, kek, dekRaw));
    dek = await subtle.importKey("raw", dekRaw, "AES-GCM", false, ["encrypt"]);
    var header112 = concat(head0, wrapped, prefix);
  } finally { dekRaw.fill(0); }

  const h = new Uint8Array(await subtle.digest("SHA-256", header112));
  const meta = new TextEncoder().encode(JSON.stringify({
    name: String(info.name ?? "file").slice(0, 255), type: String(info.type ?? "").slice(0, 127), size: blob.size,
  }));
  const metaCt = new Uint8Array(await subtle.encrypt(
    { name: "AES-GCM", iv: nonce(prefix, META_INDEX), additionalData: concat(h, new TextEncoder().encode("meta")) }, dek, meta));

  const parts = [header112, u32(metaCt.length), metaCt];
  const total = blob.size;
  const nChunks = Math.max(1, Math.ceil(total / CHUNK_SIZE));
  for (let i = 0; i < nChunks; i++) {
    const start = i * CHUNK_SIZE, end = Math.min(total, start + CHUNK_SIZE);
    const pt = await readSlice(blob, start, end);
    const isLast = i === nChunks - 1;
    const ct = new Uint8Array(await subtle.encrypt(
      { name: "AES-GCM", iv: nonce(prefix, i), additionalData: chunkAad(h, i, isLast) }, dek, pt));
    parts.push(u32(ct.length), ct);
    onProgress?.(end, total);
  }
  return new Blob(parts, { type: "application/x-thinfinitly" });
}

/** Read the public part of a .thin header (no key needed). */
export async function inspect(blob) {
  if (blob.size < FIXED_LEN) throw new ThinError("not-thin", "That doesn't look like a Thinfinitly file.");
  const head = await readSlice(blob, 0, FIXED_LEN);
  for (let i = 0; i < 4; i++) if (head[i] !== MAGIC[i]) throw new ThinError("not-thin", "That doesn't look like a Thinfinitly file.");
  const version = head[4], suite = head[5];
  if (version !== VERSION || suite !== SUITE) throw new ThinError("version", `This file uses a newer Thinfinitly format (v${version}). Please update.`);
  const dv = new DataView(head.buffer);
  return { version, suite, chunkSize: dv.getUint32(8), metaLen: dv.getUint32(112), head };
}

/**
 * Decrypt a .thin Blob. Returns { blob, name, type, size }.
 * Throws ThinError("wrong-key") if the file was locked by a different Internet Identity.
 */
export async function decryptBlob(rootKey, blob, onProgress) {
  const { chunkSize, metaLen, head } = await inspect(blob);
  if (chunkSize < 1 || chunkSize > 16 * CHUNK_SIZE) throw new ThinError("damaged", "This file is damaged.");
  const head0 = head.slice(0, 56), salt = head.slice(12, 44), wrapIv = head.slice(44, 56);
  const wrapped = head.slice(56, 104), prefix = head.slice(104, 112), header112 = head.slice(0, 112);

  const kek = await kekFor(rootKey, salt, ["decrypt"]);
  let dekRaw;
  try {
    dekRaw = new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: wrapIv, additionalData: head0 }, kek, wrapped));
  } catch {
    throw new ThinError("wrong-key", "This file was locked by a different Internet Identity (or it's damaged), so it can't be opened here.");
  }
  let dek;
  try { dek = await subtle.importKey("raw", dekRaw, "AES-GCM", false, ["decrypt"]); } finally { dekRaw.fill(0); }

  const h = new Uint8Array(await subtle.digest("SHA-256", header112));
  let off = FIXED_LEN;
  if (metaLen > 4096 || off + metaLen > blob.size) throw new ThinError("damaged", "This file is damaged.");
  let meta;
  try {
    const metaPt = await subtle.decrypt(
      { name: "AES-GCM", iv: nonce(prefix, META_INDEX), additionalData: concat(h, new TextEncoder().encode("meta")) },
      dek, await readSlice(blob, off, off + metaLen));
    meta = JSON.parse(new TextDecoder().decode(metaPt));
  } catch { throw new ThinError("damaged", "This file is damaged."); }
  off += metaLen;

  const parts = [];
  let index = 0, done = 0, sawLast = false;
  while (off < blob.size) {
    if (sawLast) throw new ThinError("damaged", "This file has extra data after the end.");
    if (off + 4 > blob.size) throw new ThinError("damaged", "This file is cut off.");
    const len = new DataView((await readSlice(blob, off, off + 4)).buffer).getUint32(0);
    off += 4;
    if (len < 16 || len > chunkSize + 16 || off + len > blob.size) throw new ThinError("damaged", "This file is cut off or damaged.");
    const ct = await readSlice(blob, off, off + len);
    off += len;
    const isLast = off === blob.size;
    let pt;
    try {
      pt = new Uint8Array(await subtle.decrypt(
        { name: "AES-GCM", iv: nonce(prefix, index), additionalData: chunkAad(h, index, isLast) }, dek, ct));
    } catch { throw new ThinError("damaged", "This file is damaged or was cut off."); }
    parts.push(pt);
    done += pt.length;
    sawLast = isLast;
    index++;
    onProgress?.(done, meta.size || done);
  }
  if (!sawLast) throw new ThinError("damaged", "This file is cut off.");
  if (typeof meta.size === "number" && meta.size !== done) throw new ThinError("damaged", "This file is damaged.");
  return { blob: new Blob(parts, { type: meta.type || "application/octet-stream" }), name: meta.name || "file", type: meta.type || "", size: done };
}

/** Suggested name for a locked file. */
export const lockedName = (name) => `${name || "file"}.thin`;
