#!/usr/bin/env node
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

function base64url(value) {
  return Buffer.from(value)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

const privateKey = fs.readFileSync(
  path.join(__dirname, "..", "keys", "test-only-jwt-private.pem"),
  "utf8",
);
const issuer = process.env.JWT_ISSUER || "kong-poc-test-issuer";
const ttl = Number(process.env.JWT_TTL_SECONDS || 3600);
const now = Math.floor(Date.now() / 1000);

const header = { alg: "RS256", typ: "JWT" };
const payload = {
  iss: issuer,
  sub: "spike-search-client",
  scope: "search",
  iat: now,
  exp: now + ttl,
  jti: crypto.randomUUID(),
};

const signingInput = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`;
const signature = crypto.sign("RSA-SHA256", Buffer.from(signingInput), privateKey);
process.stdout.write(`${signingInput}.${base64url(signature)}\n`);
