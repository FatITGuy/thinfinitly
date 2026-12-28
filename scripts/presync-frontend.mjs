// Runs at sync time (after canisters exist). Writes the per-network bits into dist/:
//   config.js                               backend canister id, API host, II URL, derivation origin
//   _headers                                strict CSP (connect-src differs local vs mainnet)
//   .well-known/ii-alternative-origins      (mainnet) lets the custom domain + other gateway hosts share the canister-URL principal
// Env from icp-cli: ICP_CLI_NETWORK, ICP_CLI_ENVIRONMENT, ICP_CLI_CID_BACKEND, ICP_CLI_CID_FRONTEND.
// Optional: THIN_LOCAL_PORT (default 8000), THIN_DERIVATION_ORIGIN (override; "none" disables, for a private smoke test only).
import { writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const network = process.env.ICP_CLI_NETWORK || "local";
const backend = process.env.ICP_CLI_CID_BACKEND;
const frontend = process.env.ICP_CLI_CID_FRONTEND || process.env.ICP_CLI_CID;
if (!backend) { console.error("presync: ICP_CLI_CID_BACKEND is not set (deploy the backend too)."); process.exit(1); }

// Decision (Nov 15, 2026, before any real user): Internet Identity principals (and therefore every user's
// vetKey) are tied to the FRONTEND CANISTER's own address https://<frontend-id>.icp0.io, not the custom domain.
// The custom domain and the other gateway hosts are listed in /.well-known/ii-alternative-origins.
// NEVER change this after users exist: everyone would get a new principal and lose access to their files.
const CUSTOM_DOMAIN = "https://thinfinitly.icp.diceco.io";
const isLocal = network !== "ic";
const port = process.env.THIN_LOCAL_PORT || "8000";
if (!isLocal && !frontend) { console.error("presync: frontend canister id unknown; refusing to write a mainnet config."); process.exit(1); }
const CANONICAL = isLocal ? null : `https://${frontend}.icp0.io`;
let derivationOrigin = CANONICAL;
if (process.env.THIN_DERIVATION_ORIGIN) derivationOrigin = process.env.THIN_DERIVATION_ORIGIN === "none" ? null : process.env.THIN_DERIVATION_ORIGIN;

const config = isLocal ? {
  network, backendCanisterId: backend, frontendCanisterId: frontend,
  host: `http://localhost:${port}`, identityProvider: `http://id.ai.localhost:${port}`,
  canonicalOrigin: CANONICAL, customDomain: CUSTOM_DOMAIN, derivationOrigin, fetchRootKey: true,
} : {
  network, backendCanisterId: backend, frontendCanisterId: frontend,
  host: "https://icp-api.io", identityProvider: "https://id.ai",
  canonicalOrigin: CANONICAL, customDomain: CUSTOM_DOMAIN, derivationOrigin, fetchRootKey: false,
};
writeFileSync(join(dist, "config.js"), `window.THIN_CONFIG = ${JSON.stringify(config, null, 2)};\n`);

const connect = isLocal
  ? `'self' http://localhost:${port} http://*.localhost:${port}`
  : "'self' https://icp-api.io https://icp0.io https://*.icp0.io https://ic0.app https://*.ic0.app https://icp.net https://*.icp.net";
const csp = [
  "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data: blob:", "media-src 'self'",
  "font-src 'self'", `connect-src ${connect}`, "worker-src 'none'", "frame-src 'none'", "object-src 'none'",
  "base-uri 'self'", "form-action 'none'", "frame-ancestors 'none'", "upgrade-insecure-requests",
].join("; ");
const headers = `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  X-Frame-Options: DENY
  Cross-Origin-Opener-Policy: unsafe-none
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()
  Content-Security-Policy: ${csp}

/*.html
  Cache-Control: public, max-age=0, must-revalidate
  Cross-Origin-Resource-Policy: same-origin

/*.js
  Cross-Origin-Resource-Policy: same-origin

/*.css
  Cross-Origin-Resource-Policy: same-origin

/*.ico
  Cross-Origin-Resource-Policy: same-origin

/*.png
  Cross-Origin-Resource-Policy: same-origin

/.well-known/ic-domains
  Cross-Origin-Resource-Policy: same-origin

/redirect.js
  Cache-Control: public, max-age=0, must-revalidate

/config.js
  Cache-Control: public, max-age=0, must-revalidate

/app.js
  Cache-Control: public, max-age=0, must-revalidate

/llms.txt
  Content-Type: text/plain; charset=utf-8
  Cross-Origin-Resource-Policy: cross-origin

/robots.txt
  Content-Type: text/plain; charset=utf-8
  Cross-Origin-Resource-Policy: cross-origin

/THREAT-MODEL.md
  Content-Type: text/markdown; charset=utf-8
  Cross-Origin-Resource-Policy: cross-origin

/.well-known/security.txt
  Content-Type: text/plain; charset=utf-8
  Cross-Origin-Resource-Policy: cross-origin

/.well-known/trust.json
  Content-Type: application/json
  Cross-Origin-Resource-Policy: cross-origin

/app.js.LEGAL.txt
  Cross-Origin-Resource-Policy: same-origin

/img/*
  Cache-Control: public, max-age=86400
  Cross-Origin-Resource-Policy: same-origin

/media/*
  Cache-Control: public, max-age=604800
  Cross-Origin-Resource-Policy: same-origin

/.well-known/ii-alternative-origins
  Content-Type: application/json
  Access-Control-Allow-Origin: *
  Cross-Origin-Resource-Policy: cross-origin
`;
writeFileSync(join(dist, "_headers"), headers);

const altPath = join(dist, ".well-known", "ii-alternative-origins");
rmSync(altPath, { force: true });
if (!isLocal && frontend) {
  mkdirSync(join(dist, ".well-known"), { recursive: true });
  // Served by the canister itself (the derivation origin). Must NOT contain the derivation origin.
  // The mutable DNS origin (thinfinitly.icp.diceco.io) is intentionally excluded; it redirects here.
  const alt = [`https://${frontend}.icp.net`, `https://${frontend}.ic0.app`];
  writeFileSync(altPath, JSON.stringify({ alternativeOrigins: alt }, null, 2) + "\n");
}
console.log(`presync: network=${network} backend=${backend} frontend=${frontend} derivationOrigin=${derivationOrigin}`);
