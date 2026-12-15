import { createServer } from "node:http";
import { Readable } from "node:stream";
import { createHmac, generateKeyPairSync, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
function signedRole(role) {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ role, exp: Math.floor(Date.now()/1000)+7200 })).toString("base64url");
  const signature = createHmac("sha256", "axion-disposable-integration-signing-key-only")
    .update(header + "." + payload).digest("base64url");
  return [header, payload, signature].join(".");
}
const secret = signedRole("service_role");
const anon = signedRole("anon");
const keys = generateKeyPairSync("ed25519");
writeFileSync(process.env.AXION_FIXTURE_CONFIG, JSON.stringify({
  secret, anon, transferSecret:randomBytes(32).toString("base64url"), admission: randomBytes(32).toString("base64url"),
  priv: keys.privateKey.export({ format: "pem", type: "pkcs8" }),
  pub: keys.publicKey.export({ format: "pem", type: "spki" })
}), { mode: 0o600 });
createServer(async (req, res) => {
  if (req.url.startsWith("/storage/v1/object/authenticated/tech-desk-documents/")) {
    if (req.headers.authorization !== "Bearer " + secret) { res.writeHead(403).end(); return; }
    if (largeVersion && req.url.endsWith("/"+largeVersion)) {
      const bytes=readFileSync(process.env.AXION_FIXTURE_WORKBOOK);
      res.writeHead(200, {"content-type":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet","content-length":bytes.length}).end(bytes);
      return;
    }
    const version = Number(req.url.split("/").at(-1) === replacement);
    res.writeHead(200, { "content-type": "text/csv" }).end(
      "Product Code,Price,Currency,Tax\nAX-0042," + (version ? "91.25" : "87.50") + ",CHF,excluded\nAX-00420,99.00,CHF,excluded\n");
    return;
  }
  if (req.url === "/fixture/large" && req.method === "POST") {
    largeVersion = "";
    for await (const chunk of req) largeVersion += chunk.toString();
    res.writeHead(204).end();
    return;
  }
  if (req.url === "/fixture/replacement" && req.method === "POST") {
    replacement = "";
    for await (const chunk of req) replacement += chunk.toString();
    res.writeHead(204).end();
    return;
  }
  const match = /^\/(auth|rest)\/v1(.*)$/.exec(req.url);
  if (!match) { res.writeHead(404).end(); return; }
  const headers = new Headers(req.headers);
  for (const name of ["host", "connection", "transfer-encoding"]) headers.delete(name);
  const port = match[1] === "auth" ? 49912 : 49913;
  const response = await fetch("http://127.0.0.1:" + port + (match[2] || "/"), {
    method: req.method, headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : Readable.toWeb(req), duplex: "half",
  }).catch(() => null);
  if (!response) { res.writeHead(502).end(); return; }
  res.writeHead(response.status, Object.fromEntries(response.headers));
  if (response.body) Readable.fromWeb(response.body).pipe(res);
  else res.end();
}).listen(49914, "127.0.0.1");
let replacement = "";
let largeVersion = "";
