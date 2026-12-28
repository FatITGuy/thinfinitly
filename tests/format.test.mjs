// Offline unit tests for the .thin format (no network). Run: node tests/format.test.mjs
import { encryptBlob, decryptBlob, rootKeyFromBytes, ThinError, CHUNK_SIZE } from "../src/thin-format.js";
import assert from "node:assert/strict";
const rnd = (n) => { const b = new Uint8Array(n); for (let o = 0; o < n; o += 65536) crypto.getRandomValues(b.subarray(o, Math.min(n, o + 65536))); return b; };
const eq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const kA = await rootKeyFromBytes(rnd(32)), kB = await rootKeyFromBytes(rnd(32));
let pass = 0;
for (const size of [0, 1, 1000, CHUNK_SIZE - 1, CHUNK_SIZE, CHUNK_SIZE + 1, 3 * CHUNK_SIZE + 12345]) {
  const data = rnd(size);
  const thin = await encryptBlob(kA, new Blob([data]), { name: `t-${size}.bin`, type: "application/x-test" });
  const out = await decryptBlob(kA, thin);
  assert.ok(eq(new Uint8Array(await out.blob.arrayBuffer()), data), `round-trip ${size}`);
  assert.equal(out.name, `t-${size}.bin`); assert.equal(out.type, "application/x-test");
  await assert.rejects(decryptBlob(kB, thin), (e) => e instanceof ThinError && e.code === "wrong-key");
  pass += 2;
}
// tamper / truncate / extend
const data = rnd(2 * CHUNK_SIZE + 77);
const thin = new Uint8Array(await (await encryptBlob(kA, new Blob([data]), { name: "x" })).arrayBuffer());
const flip = thin.slice(); flip[flip.length - 100] ^= 1;
await assert.rejects(decryptBlob(kA, new Blob([flip])), (e) => e.code === "damaged");
const firstChunkEnd = 116 + new DataView(thin.buffer).getUint32(112) + 4 + CHUNK_SIZE + 16;
await assert.rejects(decryptBlob(kA, new Blob([thin.slice(0, firstChunkEnd)])), (e) => e.code === "damaged");
await assert.rejects(decryptBlob(kA, new Blob([thin, new Uint8Array([1, 2, 3])])), (e) => e.code === "damaged");
const hdr = thin.slice(); hdr[20] ^= 1; // salt
await assert.rejects(decryptBlob(kA, new Blob([hdr])), (e) => e.code === "wrong-key");
await assert.rejects(decryptBlob(kA, new Blob([new TextEncoder().encode("hello world, not a thin file at all.".repeat(5))])), (e) => e.code === "not-thin");
pass += 5;
console.log(`format tests: ${pass} passed`);
