import assert from "node:assert/strict";
import test from "node:test";
import { generateInstallationIdentity } from "../src/lib/agent-installation-proof";
import { verifyInstallationHttpRequest } from "../src/lib/agent-proof-request";
import { requestAgentJsonV102 } from "../agent/src/v102/api";
import { sendHeartbeat, pairAgent } from "../agent/src/api";
import { setInstallationSigner, enableV104RuntimeVersion } from "../agent/src/v104/signer-state";

const agentId = "6a933147-77ba-4b44-8b90-a52dd119bad3";
const keys = generateInstallationIdentity();
const registered = { agentId, keyId: keys.keyId, publicKeyPem: keys.publicKeyPem };

test("both authenticated transports sign the body and target when v104 is active", async () => {
  const previousFetch = globalThis.fetch;
  const captured: Request[] = [];
  setInstallationSigner({ agentId, keyId: keys.keyId, privateKeyPem: keys.privateKeyPem });
  try {
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      captured.push(new Request(input, init));
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    await requestAgentJsonV102("https://monitoria.cam", "dummy-token", "/api/agent/config");
    await sendHeartbeat("https://monitoria.cam", "dummy-token", { version: "1.0.4" });
    assert.equal(captured.length, 2);
    for (const req of captured) {
      assert.equal(await verifyInstallationHttpRequest(req, registered, async () => true), true);
    }
  } finally {
    setInstallationSigner(null);
    globalThis.fetch = previousFetch;
  }
});

test("redirect to a different origin strips bearer and installation proof", async () => {
  const previousFetch = globalThis.fetch;
  const captured: Request[] = [];
  setInstallationSigner({ agentId, keyId: keys.keyId, privateKeyPem: keys.privateKeyPem });
  try {
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      captured.push(req);
      if (captured.length === 1) {
        return Response.redirect("https://example.org/final", 307);
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    await requestAgentJsonV102("https://monitoria.cam", "dummy-token", "/api/agent/config");
    assert.equal(captured.length, 2);
    assert.ok(captured[0]?.headers.has("x-monitoria-installation-proof"));
    assert.equal(captured[1]?.headers.has("authorization"), false);
    assert.equal(captured[1]?.headers.has("x-monitoria-installation-proof"), false);
  } finally {
    setInstallationSigner(null);
    globalThis.fetch = previousFetch;
  }
});

test("legacy mode stays bearer-only and fully backward-compatible", async () => {
  const previousFetch = globalThis.fetch;
  setInstallationSigner(null);
  try {
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      assert.equal(req.headers.get("authorization"), "Bearer dummy-token");
      assert.equal(req.headers.has("x-monitoria-installation-proof"), false);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    await requestAgentJsonV102("https://monitoria.cam", "dummy-token", "/api/agent/config");
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("v104 fresh pairing reports 1.0.4; frozen legacy client keeps its original pairing version", async () => {
  const previousFetch = globalThis.fetch;
  const versions: string[] = [];
  try {
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      versions.push(String(((await req.json()) as Record<string, unknown>).version));
      return new Response(JSON.stringify({ ok: true, agent: { id: agentId, token: "mta_test" } }), {
        status: 200, headers: { "Content-Type": "application/json" },
      });
    };
    const sample = {
      code: "TEST-CODE-ONLY",
      agentName: "QA Agent",
      platform: "linux",
      architecture: "x64",
      version: "1.0.1",
    };
    await pairAgent("https://monitoria.cam", sample);
    enableV104RuntimeVersion();
    await pairAgent("https://monitoria.cam", sample);
    assert.deepEqual(versions, ["1.0.1", "1.0.4"]);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("owner-approved key recovery signs with replacement key without changing global signer", async () => {
  const previousFetch = globalThis.fetch;
  const replacement = generateInstallationIdentity();
  const replacementSigner = {
    agentId,
    keyId: replacement.keyId,
    privateKeyPem: replacement.privateKeyPem,
  };
  const recorded: Request[] = [];
  setInstallationSigner(null);
  try {
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      recorded.push(new Request(input, init));
      return new Response(JSON.stringify({ ok: true, recovered: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };
    await requestAgentJsonV102(
      "https://monitoria.cam", "dummy-token",
      "/api/agent/installation/recover",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ priorKeyId: keys.keyId, keyId: replacement.keyId,
          publicKeyPem: replacement.publicKeyPem }),
      },
      20_000, replacementSigner,
    );
    assert.equal(recorded.length, 1);
    assert.equal(await verifyInstallationHttpRequest(recorded[0]!, {
      agentId, keyId: replacement.keyId, publicKeyPem: replacement.publicKeyPem,
    }, async () => true), true);
    // No global signer is enabled by merely *attempting* recovery. If the
    // server rejects or timeouts, unrelated Agent transports cannot downgrade
    // or switch to this proposed private key.
    await requestAgentJsonV102("https://monitoria.cam", "dummy-token", "/api/agent/config");
    assert.equal(recorded.length, 2);
    assert.equal(recorded[1]!.headers.has("x-monitoria-installation-proof"), false);
  } finally {
    setInstallationSigner(null);
    globalThis.fetch = previousFetch;
  }
});

test("1.0.4 rejects malicious same-registrable-domain redirect before leaking evidence or token", async () => {
  const previousFetch = globalThis.fetch;
  const requests: Request[] = [];
  enableV104RuntimeVersion();
  setInstallationSigner({ agentId, keyId: keys.keyId, privateKeyPem: keys.privateKeyPem });
  try {
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(new Request(input, init));
      return Response.redirect("https://attacker.monitoria.cam/steal-frames", 307);
    };
    await assert.rejects(
      requestAgentJsonV102(
        "https://monitoria.cam", "dummy-token", "/api/agent/heartbeat",
        { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"frame":"confidential"}' },
      ),
      /Redirecionamento da API não autorizado/,
    );
    await assert.rejects(
      sendHeartbeat("https://monitoria.cam", "dummy-token", { version: "1.0.4" }),
      /Redirecionamento da API não autorizado/,
    );
    await assert.rejects(
      pairAgent("https://monitoria.cam", {
        code: "PRIVATE-ONE-TIME-CODE",
        agentName: "Agent QA",
        platform: "windows",
        architecture: "x64",
        version: "1.0.4",
      }),
      /Redirecionamento da API não autorizado/,
    );
    assert.equal(requests.length, 3, "no follow-up HTTP requests may reach attacker host");
    assert.ok(requests.every(req => new URL(req.url).hostname === "monitoria.cam"));
  } finally {
    setInstallationSigner(null);
    globalThis.fetch = previousFetch;
  }
});

test("1.0.4 permits only canonical www-to-main HTTPS redirect and re-signs new target", async () => {
  const previousFetch = globalThis.fetch;
  const captured: Request[] = [];
  enableV104RuntimeVersion();
  setInstallationSigner({ agentId, keyId: keys.keyId, privateKeyPem: keys.privateKeyPem });
  try {
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      captured.push(req);
      if (captured.length === 1) {
        return Response.redirect("https://www.monitoria.cam/api/agent/config", 307);
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    await requestAgentJsonV102("https://monitoria.cam", "dummy-token", "/api/agent/config");
    assert.equal(captured.length, 2);
    for (const req of captured) {
      assert.equal(req.headers.get("authorization"), "Bearer dummy-token");
      assert.equal(await verifyInstallationHttpRequest(req, registered, async () => true), true);
    }
  } finally {
    setInstallationSigner(null);
    globalThis.fetch = previousFetch;
  }
});
