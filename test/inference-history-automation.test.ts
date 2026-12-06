import assert from "node:assert/strict";
import { constants, createDecipheriv, generateKeyPairSync, privateDecrypt, sign } from "node:crypto";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { sealHistoricalPart, verifyHistoryProof } from "../src/inference-lab/automation";
import { historyPilotOrganization } from "../src/inference-lab/scope";

test("scopes a Preview proof to its grant, host, event, part and lifetime and seals the response", () => {
  const now = 1_800_000_000;
  const expires = now + 60;
  const eventId = "48fdd856-a421-4dea-acb9-b675ff1830e9";
  const origin = "https://monitoria-private-preview.vercel.app";
  const signer = generateKeyPairSync("ed25519");
  const recipient = generateKeyPairSync("rsa", { modulusLength: 3072 });
  const context = Buffer.from(["monitoria-history-automation/1", origin, historyPilotOrganization, eventId, "0", expires].join("\n"));
  const signature = sign(null, context, signer.privateKey).toString("base64url");
  const grant = JSON.stringify({
    signingKey: signer.publicKey.export({ format: "pem", type: "spki" }),
    recipientKey: recipient.publicKey.export({ format: "pem", type: "spki" }),
    expiresAt: now + 120, events: [eventId],
  });
  const url = new URL(`/api/vip/inference-history/automation?event=${eventId}&part=0&expires=${expires}&signature=${signature}`, origin);
  const header = `MonitorIA ${expires}.${signature}`;
  assert.equal(verifyHistoryProof(url, grant, now, null, false), null);
  assert.equal(verifyHistoryProof(url, grant, now, "Bearer invalid", false), null);
  assert.equal(verifyHistoryProof(url, grant, expires, header, false), null);
  assert.equal(verifyHistoryProof(new URL(url.href.replace("part=0", "part=1")), grant, now, header, false), null);
  assert.equal(verifyHistoryProof(new URL(url.href.replace(origin, "https://another.vercel.app")), grant, now, header, false), null);
  assert.equal(verifyHistoryProof(url, grant.replace(eventId, historyPilotOrganization), now, header, false), null);
  const proof = verifyHistoryProof(url, grant, now, header, false);
  assert.ok(proof);
  assert.ok(verifyHistoryProof(url, grant, now, null, true));
  const sealed = sealHistoricalPart({ sample: "evidence" }, proof);
  assert.equal(sealed.includes("evidence"), false);
  const [wrapped, iv, tag, body] = sealed.split(".").slice(1).map((chunk) => Buffer.from(chunk, "base64url"));
  const key = privateDecrypt({ key: recipient.privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, wrapped);
  const decrypt = (associated: Buffer) => {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(associated);
    decipher.setAuthTag(tag);
    return JSON.parse(gunzipSync(Buffer.concat([decipher.update(body), decipher.final()])).toString());
  };
  assert.deepEqual(decrypt(context), { sample: "evidence" });
  assert.throws(() => decrypt(Buffer.from("other")));
});

test("a station grant cannot fetch raw frames or clip ranges and a clip grant cannot mint station links", () => {
  const now = 1_800_000_000;
  const expires = now + 60;
  const origin = "https://monitoria-private-preview.vercel.app";
  const eventId = "48fdd856-a421-4dea-acb9-b675ff1830e9";
  const signer = generateKeyPairSync("ed25519");
  const recipient = generateKeyPairSync("rsa", { modulusLength: 3072 });
  const common = {
    signingKey: signer.publicKey.export({ format: "pem", type: "spki" }),
    recipientKey: recipient.publicKey.export({ format: "pem", type: "spki" }),
    expiresAt: now + 120, events: [eventId],
  };
  const read = (part: string, grant: object) => {
    const context = Buffer.from(["monitoria-history-automation/1", origin, historyPilotOrganization, eventId, part, expires].join("\n"));
    const authorization = `MonitorIA ${expires}.${sign(null, context, signer.privateKey).toString("base64url")}`;
    const url = new URL(`/api/vip/inference-history/automation?event=${eventId}&part=${part}`, origin);
    return verifyHistoryProof(url, JSON.stringify(grant), now, authorization, false);
  };
  const station = { ...common, allowStation: true };
  assert.equal(read("station", station)?.grantExpiresAt, now + 120);
  assert.equal(read("all", station), null);
  assert.equal(read("clip-0", station), null);
  const ranges = { ...common, allowClips: true };
  assert.ok(read("clip-0", ranges));
  assert.equal(read("station", ranges), null);
});
