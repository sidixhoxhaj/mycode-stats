#!/usr/bin/env node
// Writes latest.json for the Tauri updater (ADR 0017) and checks every signature against the public
// key in src-tauri/tauri.conf.json first, so a release signed with the wrong key never goes out
// (the apps would refuse it, and be stuck on the old version).
//
//   node scripts/release-manifest.mjs <folder> <tag> <owner/repo> [notes]
//
// <folder> holds the update files and their .sig files from `tauri signer sign`:
//   *_aarch64.app.tar.gz  *_x64.app.tar.gz  *_x64-setup.exe
// No dependencies: Node's crypto checks the Ed25519 signatures (minisign format).
import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [dir, tag, repo, notes = ""] = process.argv.slice(2);
if (!dir || !tag || !repo) {
  console.error("usage: release-manifest.mjs <folder> <tag> <owner/repo> [notes]");
  process.exit(2);
}

const conf = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
const version = conf.version;
if (tag !== `v${version}`) fail(`tag ${tag} doesn't match the app version ${version}`);

const PLATFORMS = [
  ["darwin-aarch64", (f) => f.endsWith("_aarch64.app.tar.gz")],
  ["darwin-x86_64", (f) => f.endsWith("_x64.app.tar.gz")],
  ["windows-x86_64", (f) => f.endsWith("_x64-setup.exe")],
];

/** A minisign file inside Tauri's base64 wrapper: its second line, decoded. */
function minisignLine(b64, what) {
  const text = Buffer.from(b64.trim(), "base64").toString("utf8");
  const lines = text.split("\n").map((l) => l.trim());
  if (!lines[1]) fail(`${what} isn't in minisign format`);
  return { raw: Buffer.from(lines[1], "base64"), lines };
}

const pubkey = conf.plugins?.updater?.pubkey ?? "";
if (pubkey.startsWith("REPLACE-")) fail("put the updater's public key in tauri.conf.json first (ADR 0017)");
const pub = minisignLine(pubkey, "the public key in tauri.conf.json").raw;
if (pub.length !== 42 || pub.subarray(0, 2).toString() !== "Ed") fail("the public key in tauri.conf.json isn't an Ed25519 minisign key");
const keyId = pub.subarray(2, 10);
const key = createPublicKey({
  key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), pub.subarray(10)]),
  format: "der",
  type: "spki",
});

function check(file, sigB64) {
  const { raw, lines } = minisignLine(sigB64, `${file}.sig`);
  if (raw.length !== 74) fail(`${file}.sig has the wrong length`);
  const alg = raw.subarray(0, 2).toString();
  if (alg !== "Ed" && alg !== "ED") fail(`${file}.sig uses an unknown algorithm`);
  if (!raw.subarray(2, 10).equals(keyId)) fail(`${file} was signed with a different key than the one in tauri.conf.json`);
  const data = readFileSync(join(dir, file));
  const message = alg === "ED" ? createHash("blake2b512").update(data).digest() : data;
  const sig = raw.subarray(10);
  if (!verify(null, message, key, sig)) fail(`${file}: the signature doesn't match the file`);
  // The trusted comment is signed too (signature + comment text).
  const trusted = (lines[2] ?? "").replace(/^trusted comment: /, "");
  const globalSig = Buffer.from(lines[3] ?? "", "base64");
  if (!verify(null, Buffer.concat([sig, Buffer.from(trusted)]), key, globalSig)) fail(`${file}: the signed comment doesn't match`);
  // The app requires the version inside the signature (requireSignedVersion), so an old signed
  // file can't be offered under a newer version number.
  if (!trusted.split("\t").includes(`version:${version}`)) fail(`${file} isn't signed for version ${version} (sign with --app-version)`);
}

const files = readdirSync(dir);
const platforms = {};
for (const [name, match] of PLATFORMS) {
  const file = files.find((f) => match(f) && f.includes(`_${version}_`));
  if (!file) fail(`no update file for ${name} (version ${version}) in ${dir}`);
  const signature = readFileSync(join(dir, `${file}.sig`), "utf8").trim();
  check(file, signature);
  platforms[name] = {
    signature,
    url: `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(file)}`,
  };
  console.log(`ok  ${name.padEnd(15)} ${file}`);
}

writeFileSync(
  join(dir, "latest.json"),
  JSON.stringify({ version, notes, pub_date: new Date().toISOString(), platforms }, null, 2) + "\n",
);
console.log(`wrote ${join(dir, "latest.json")}`);

function fail(msg) {
  console.error(`release-manifest: ${msg}`);
  process.exit(1);
}
