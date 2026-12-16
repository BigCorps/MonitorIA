#!/usr/bin/env python3
"""Read-only public probe of the shared MonitorIA MCP server and listing URLs.

    python3 -I submissions/scripts/probe_mcp_public.py [--base https://monitoria.cam]

Uses only anonymous requests: protocol discovery, a tools/call that MUST be
rejected, OAuth discovery documents and the public policy pages. It never sends
credentials, never calls a tool successfully and writes nothing remotely.
Exit code 0 means no blocking finding; 1 means at least one blocking finding.
"""
from __future__ import annotations

import argparse
import json
import re
import ssl
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CONSTANTS_TS = ROOT / "src/mcp/constants.ts"
MCP_JSON = ROOT / "submissions/openai/source/.mcp.json"
CA_BUNDLE = Path("/root/.ccr/ca-bundle.crt")

results: list[tuple[str, str, str]] = []


def record(status: str, check: str, detail: str) -> None:
    results.append((status, check, detail))


def ssl_context() -> ssl.SSLContext:
    if CA_BUNDLE.exists():
        return ssl.create_default_context(cafile=str(CA_BUNDLE))
    return ssl.create_default_context()


CTX = ssl_context()


def request(url: str, body: object | None = None, headers: dict | None = None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method="POST" if data else "GET")
    req.add_header("User-Agent", "monitoria-directory-probe/1.0")
    if data:
        req.add_header("Content-Type", "application/json")
        req.add_header("Accept", "application/json, text/event-stream")
    for key, value in (headers or {}).items():
        req.add_header(key, value)
    try:
        with urllib.request.urlopen(req, context=CTX, timeout=30) as resp:
            return resp.status, dict(resp.headers), resp.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as err:
        return err.code, dict(err.headers), err.read().decode("utf-8", "replace")


def rpc_body(text: str) -> dict:
    line = next((l for l in text.splitlines() if l.startswith("data:")), None)
    return json.loads(line[5:].strip() if line else text)


def header(headers: dict, name: str) -> str:
    return next((v for k, v in headers.items() if k.lower() == name.lower()), "")


def expected_tools() -> list[str]:
    block = CONSTANTS_TS.read_text().split("MCP_PUBLIC_TOOL_NAMES = [", 1)[1].split("] as const", 1)[0]
    return re.findall(r'"([a-z_]+)"', block)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="https://monitoria.cam")
    base = parser.parse_args().base.rstrip("/")
    mcp = f"{base}/mcp"

    status, _, text = request(mcp, {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
        "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "probe", "version": "1"}}})
    info = rpc_body(text).get("result", {}).get("serverInfo", {}) if status == 200 else {}
    record("ok" if status == 200 else "BLOCK", "initialize anônimo", f"HTTP {status} {info}")

    status, _, text = request(mcp, {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}})
    tools = rpc_body(text).get("result", {}).get("tools", []) if status == 200 else []
    names = [t["name"] for t in tools]
    expected = expected_tools()
    same = sorted(names) == sorted(expected)
    record("ok" if same and len(names) == 17 else "BLOCK", "tools/list = constants.ts", f"{len(names)} ferramentas; divergência: {sorted(set(names) ^ set(expected))}")
    bad_annotations = [t["name"] for t in tools if not t.get("title") or (t.get("annotations") or {}).get("readOnlyHint") is not True
                       or (t.get("annotations") or {}).get("destructiveHint") is not False or (t.get("annotations") or {}).get("openWorldHint") is not False]
    record("ok" if not bad_annotations else "BLOCK", "title + readOnly/destructive/openWorld", f"inconsistentes: {bad_annotations}")
    no_oauth_scheme = [t["name"] for t in tools if {"type": "oauth2", "scopes": []} not in ((t.get("_meta") or {}).get("securitySchemes") or [])]
    noauth = [t["name"] for t in tools if any(s.get("type") == "noauth" for s in ((t.get("_meta") or {}).get("securitySchemes") or []))]
    record("ok" if not no_oauth_scheme and not noauth else "BLOCK", "securitySchemes somente oauth2", f"sem oauth2: {no_oauth_scheme}; com noauth: {noauth}")
    long_names = [n for n in names if len(n) > 64]
    record("ok" if not long_names else "BLOCK", "nomes <= 64", str(long_names))
    without_output_schema = [t["name"] for t in tools if not t.get("outputSchema")]
    record("info", "outputSchema declarado", f"{17 - len(without_output_schema)} de 17 (structuredContent é retornado sem outputSchema)")

    call = {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "list_sites", "arguments": {}}}
    for label, extra in (("sem token", {}), ("token inválido", {"Authorization": "Bearer invalid.token.value"})):
        status, headers, _ = request(mcp, call, extra)
        www = header(headers, "WWW-Authenticate")
        ok = status == 401 and "resource_metadata=" in www
        record("ok" if ok else "BLOCK", f"tools/call {label}", f"HTTP {status} WWW-Authenticate={www!r}")
    status, _, _ = request(mcp, [{"jsonrpc": "2.0", "id": 1, "method": "tools/list"}, call])
    record("ok" if status == 401 else "BLOCK", "lote discovery+call", f"HTTP {status}")
    status, _, _ = request(mcp, {"jsonrpc": "2.0", "id": 9, "method": "resources/list"})
    record("ok" if status == 401 else "BLOCK", "método não listado exige OAuth", f"resources/list HTTP {status}")

    status, _, text = request(f"{base}/.well-known/oauth-protected-resource/mcp")
    prm = json.loads(text) if status == 200 else {}
    record("ok" if prm.get("resource") == mcp else "BLOCK", "Protected Resource Metadata", f"HTTP {status} resource={prm.get('resource')}")
    issuer = (prm.get("authorization_servers") or [None])[0]
    if issuer:
        origin, path = re.match(r"(https://[^/]+)(.*)", issuer).groups()
        status, _, text = request(f"{origin}/.well-known/oauth-authorization-server{path}")
        meta = json.loads(text) if status == 200 else {}
        record("ok" if meta.get("issuer") == issuer else "BLOCK", "issuer do servidor de autorização", f"{meta.get('issuer')}")
        record("ok" if "S256" in meta.get("code_challenge_methods_supported", []) else "BLOCK", "PKCE S256", str(meta.get("code_challenge_methods_supported")))
        record("ok" if meta.get("registration_endpoint") else "BLOCK", "DCR registration_endpoint", str(meta.get("registration_endpoint")))
        record("ok" if "refresh_token" in meta.get("grant_types_supported", []) else "warn", "refresh_token", str(meta.get("grant_types_supported")))
        record("info", "CIMD", "anunciado" if meta.get("client_id_metadata_document_supported") else "não anunciado (usar DCR)")
        record("info", "token_endpoint_auth_methods", str(meta.get("token_endpoint_auth_methods_supported")))
        prm_scopes, as_scopes = set(prm.get("scopes_supported", [])), set(meta.get("scopes_supported", []))
        record("ok" if prm_scopes <= as_scopes else "warn", "escopos PRM ⊆ AS", f"PRM {sorted(prm_scopes)} / AS {sorted(as_scopes)}")
        declared = json.loads(MCP_JSON.read_text())["mcpServers"]
        auth = next(iter(declared.values()))["extensions"]["com.openai"]["auth"]
        mismatch = {k: (auth.get(k2), meta.get(k)) for k, k2 in (("authorization_endpoint", "authorizationUrl"), ("token_endpoint", "tokenUrl"), ("registration_endpoint", "registrationUrl")) if auth.get(k2) != meta.get(k)}
        record("ok" if not mismatch else "BLOCK", ".mcp.json = metadata OAuth real", str(mismatch or "idênticos"))

    pages = {
        "site": base,
        "mcp": f"{base}/integrations/monitoria-mcp",
        "privacy": f"{base}/integrations/monitoria-mcp/privacy",
        "terms": f"{base}/integrations/monitoria-mcp/terms",
        "support": f"{base}/integrations/monitoria-mcp/support",
        "aviso": f"{base}/aviso-de-monitoramento",
    }
    texts = {}
    for key, url in pages.items():
        status, _, text = request(url)
        visible = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", text, flags=re.S | re.I)
        texts[key] = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", visible))
        record("ok" if status == 200 else "BLOCK", f"página {key}", f"HTTP {status} {url}")
    support = texts.get("support", "")
    record("BLOCK" if "substitua este parágrafo" in support else "ok", "suporte sem texto provisório", "texto provisório presente" if "substitua este parágrafo" in support else "ok")
    record("ok" if re.search(r"[\w.+-]+@[\w-]+\.[\w.]+|whatsapp|wa\.me", support, re.I) else "BLOCK", "suporte com contato verificável", "")
    privacy = texts.get("privacy", "")
    record("ok" if re.search(r"Claude|Anthropic", privacy) else "warn", "privacidade cita Claude/Anthropic", "")
    record("ok" if re.search(r"Claude", texts.get("mcp", "")) else "warn", "página MCP cita Claude", "")
    record("ok" if re.search(r"informar|aviso", texts.get("mcp", ""), re.I) else "warn", "página MCP com aviso às pessoas monitoradas", "")

    width = max(len(c) for _, c, _ in results)
    for status, check, detail in results:
        print(f"[{status:5}] {check.ljust(width)}  {detail}")
    blocking = sum(1 for s, _, _ in results if s == "BLOCK")
    print(f"\n{blocking} achado(s) bloqueante(s).")
    return 1 if blocking else 0


if __name__ == "__main__":
    sys.exit(main())
