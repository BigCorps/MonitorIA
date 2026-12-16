#!/usr/bin/env python3
"""Build and validate the MonitorIA OpenAI plugin ZIPs (Codex compatibility format).

Standard library only. Run with `python3 -I` from the repository root:

    python3 -I submissions/scripts/build_openai_package.py              # gera as 3 variantes canônicas
    python3 -I submissions/scripts/build_openai_package.py --check-only # valida e confere reprodutibilidade
    python3 -I submissions/scripts/build_openai_package.py --variant minimal --transport none --check-only

The approved 1.0.2 archive (submissions/openai/original/, read-only) is the
source of identity: name, author, interface fields and the icon bytes come from
it. Each variant may differ from it only in an explicit allowlist of fields:

    minimal       version, mcpServers
    transparency  version, mcpServers, interface.longDescription, publication.release_notes

Transport: `http` adds "type": "http" to the Codex .mcp.json server entry
(resposta do suporte automatizado da OpenAI no chamado #17823458); `none` omits it, as
in the public Codex example. The ZIP is deterministic: same input, same bytes.

Nothing here contacts OpenAI or uploads anything.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import re
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_ORIGINAL = ROOT / "submissions/openai/original/app-6a7212127dd881919903838689b8156b-1.0.2.zip"
SOURCE = ROOT / "submissions/openai/source"
ARTIFACTS = ROOT / "submissions/openai/artifacts"
REVIEW_CASES = ROOT / "submissions/openai/review/test-cases.json"
CONSTANTS_TS = ROOT / "src/mcp/constants.ts"

APPROVED_NAME = "app-6a7212127dd881919903838689b8156b"
APPROVED_VERSION = (1, 0, 2)
CANONICAL_MCP_URL = "https://monitoria.cam/mcp"
EXPECTED_AUTH_ORIGIN = "https://xwejfayeackbrilipgrj.supabase.co"
FIXED_ZIP_DATE = (1980, 1, 1, 0, 0, 0)
CODEX_TRANSPORT_TYPES = {"http"}
VARIANT_ALLOWED_DIFF = {
    "minimal": {"version", "mcpServers"},
    "transparency": {"version", "mcpServers", "interface.longDescription", "extensions.com.openai.publication.release_notes"},
}
CANONICAL_BUILDS = [
    ("minimal", "http"),
    ("transparency", "http"),
    ("minimal", "none"),
]

ALLOWED_FILES = {
    ".codex-plugin/plugin.json",
    ".mcp.json",
}
FORBIDDEN_NAMES = {".app.json", "hooks", "hooks.json", ".env"}
SECRET_PATTERNS = [
    re.compile(r"eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"),  # JWT
    re.compile(r"sb_secret_[A-Za-z0-9]+"),
    re.compile(r"service_role", re.I),
    re.compile(r"client_secret\"\s*:", re.I),
    re.compile(r"sk-[A-Za-z0-9]{20,}"),
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
    re.compile(r"rtsp://", re.I),
    re.compile(r"[?&](token|X-Amz-Signature|sig)=", re.I),
]
FORBIDDEN_KEYS = {"test_credentials", "reviewer_instructions", "headers", "apps", "hooks"}


class Report:
    def __init__(self) -> None:
        self.errors: list[str] = []
        self.warnings: list[str] = []
        self.notes: list[str] = []

    def error(self, msg: str) -> None:
        self.errors.append(msg)

    def warn(self, msg: str) -> None:
        self.warnings.append(msg)

    def note(self, msg: str) -> None:
        self.notes.append(msg)


def https_url(value: object, max_len: int = 1024) -> bool:
    return (
        isinstance(value, str)
        and value.startswith("https://")
        and len(value) <= max_len
        and "#" not in value
        and "@" not in value.split("/")[2]
    )


def semver(value: str) -> tuple[int, int, int] | None:
    m = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)", value or "")
    return tuple(int(x) for x in m.groups()) if m else None  # type: ignore[return-value]


def walk_keys(value: object, path: str = ""):
    if isinstance(value, dict):
        for key, child in value.items():
            yield f"{path}.{key}" if path else key, key, child
            yield from walk_keys(child, f"{path}.{key}" if path else key)
    elif isinstance(value, list):
        for index, child in enumerate(value):
            yield from walk_keys(child, f"{path}[{index}]")


def public_tool_names() -> list[str]:
    text = CONSTANTS_TS.read_text(encoding="utf-8")
    block = text.split("MCP_PUBLIC_TOOL_NAMES = [", 1)[1].split("] as const", 1)[0]
    return re.findall(r'"([a-z_]+)"', block)


def validate_manifest(plugin: dict, mcp: dict, files: dict[str, bytes], report: Report) -> None:
    name = plugin.get("name")
    if not isinstance(name, str) or not re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", name) or len(name) > 64:
        report.error("name: kebab-case minúsculo, até 64 caracteres")
    if name != APPROVED_NAME:
        report.error(f"name diverge do plugin aprovado ({APPROVED_NAME}); atualização seria recusada (plugin_name_mismatch)")

    version = semver(str(plugin.get("version", "")))
    if not version:
        report.error("version: semver explícito obrigatório")
    elif version <= APPROVED_VERSION:
        report.error("version deve ser maior que 1.0.2")

    description = plugin.get("description")
    if not isinstance(description, str) or not description or len(description) > 4000:
        report.error("description obrigatória (até 4000)")
    author = plugin.get("author") or {}
    if not isinstance(author.get("name"), str) or not author["name"] or len(author["name"]) > 120:
        report.error("author.name obrigatório (até 120)")
    if "url" in author and not https_url(author["url"], 2048):
        report.error("author.url deve ser HTTPS")
    if "homepage" in plugin and not https_url(plugin["homepage"], 2048):
        report.error("homepage deve ser HTTPS")
    if len(plugin.get("keywords", [])) > 25:
        report.error("keywords: no máximo 25")
    if plugin.get("mcpServers") != "./.mcp.json":
        report.error('mcpServers deve ser "./.mcp.json" no formato Codex')
    if "$schema" in plugin:
        report.error("$schema não deve aparecer no formato Codex")
    if "skills" in plugin and not (SOURCE / "skills").exists():
        report.error("skills declarado sem diretório skills/")

    interface = plugin.get("interface") or {}
    limits = {"displayName": 30, "shortDescription": 30, "longDescription": 4000, "developerName": 80}
    for key, limit in limits.items():
        value = interface.get(key)
        if not isinstance(value, str) or not value.strip() or len(value) > limit:
            report.error(f"interface.{key} obrigatório (até {limit})")
    if not interface.get("category"):
        report.error("interface.category obrigatório")
    caps = interface.get("capabilities")
    if not isinstance(caps, list) or len(caps) > 20 or any(len(str(c)) > 120 for c in caps):
        report.error("interface.capabilities: lista (máx. 20 x 120)")
    if isinstance(caps, list) and any(str(c).lower() == "write" for c in caps):
        report.error("interface.capabilities não pode declarar escrita: todas as ferramentas são somente leitura")
    for key in ("websiteURL", "supportURL", "privacyPolicyURL", "termsOfServiceURL"):
        if not https_url(interface.get(key)):
            report.error(f"interface.{key} obrigatório e HTTPS (até 1024)")
    prompts = interface.get("defaultPrompt", [])
    if not isinstance(prompts, list) or len(prompts) > 3 or any(len(p) > 128 for p in prompts):
        report.error("interface.defaultPrompt: até 3 strings de até 128")
    color = interface.get("brandColor")
    if color is not None and not re.fullmatch(r"#[0-9A-Fa-f]{6}", color):
        report.error("interface.brandColor deve ser #RRGGBB")
    for key in ("composerIcon", "logo"):
        path = interface.get(key)
        if not isinstance(path, str) or not path.startswith("./"):
            report.error(f"interface.{key} obrigatório e relativo (./)")
        elif path[2:] not in files:
            report.error(f"interface.{key} aponta para arquivo ausente: {path}")

    for full, key, _ in walk_keys(plugin):
        if key in FORBIDDEN_KEYS:
            report.error(f"chave proibida em plugin.json para diretório público: {full}")

    servers = mcp.get("mcpServers")
    if not isinstance(servers, dict) or len(servers) != 1:
        report.error("declare exatamente um servidor MCP remoto em .mcp.json")
        return
    (server_key, server), = servers.items()
    if server.get("url") != CANONICAL_MCP_URL:
        report.error(f"URL MCP deve permanecer {CANONICAL_MCP_URL} (troca de origem exige novo plugin)")
    transport = server.get("type")
    if transport is not None and transport not in CODEX_TRANSPORT_TYPES:
        report.error(f'type "{transport}" não pertence ao .mcp.json Codex ("streamable-http" é do mcp.json portátil); use "http" ou omita')
    if server.get("headers"):
        report.error("headers não vazios não são aceitos em servidores remotos públicos")
    if "command" in server or "args" in server:
        report.error("servidor local (command/args) não é aceito nesta submissão")
    if "id" in server and not re.fullmatch(r"(asdk_app_|connector_|templated_apps_)[A-Za-z0-9][A-Za-z0-9_-]*", str(server["id"])):
        report.error("mcpServers.*.id com formato inválido (app_id_format)")
    auth = (((server.get("extensions") or {}).get("com.openai") or {}).get("auth")) or {}
    auth_type = auth.get("type")
    if auth_type not in {"oauth", "mixed"}:
        report.error("auth.type deve ser oauth (nunca none para câmeras)")
    if auth_type == "mixed":
        report.error("auth.type mixed exige ferramentas anônimas; todas as 17 exigem OAuth (ver PACKAGE-COMPARISON.md)")
    for key in ("authorizationUrl", "tokenUrl"):
        if not https_url(auth.get(key)):
            report.error(f"auth.{key} obrigatório e HTTPS")
        elif not str(auth[key]).startswith(EXPECTED_AUTH_ORIGIN + "/auth/v1/"):
            report.error(f"auth.{key} fora do servidor de autorização Supabase do projeto")
    client = auth.get("client") or {}
    mode = client.get("mode")
    if mode == "dcr":
        if not https_url(auth.get("registrationUrl")):
            report.error("client.mode dcr exige registrationUrl HTTPS")
        if set(client) - {"mode", "tokenEndpointAuthMethod"}:
            report.error("client dcr não deve conter clientId/segredos")
    elif mode == "cimd":
        if set(client) != {"mode"}:
            report.error("client cimd deve conter apenas mode")
        report.warn("cimd escolhido, mas o servidor de autorização não anuncia client_id_metadata_document_supported")
    elif mode == "provided":
        report.error("provided exige clientId gerenciado no dashboard; não usado nesta integração")
    else:
        report.error("auth.client.mode obrigatório")
    if "resource" in auth and auth["resource"] != CANONICAL_MCP_URL:
        report.error("auth.resource deve ser o recurso canônico (audience do token)")
    report.note(f"servidor MCP declarado: chave '{server_key}', auth {auth_type}/{mode}")


def scan_secrets(files: dict[str, bytes], report: Report) -> None:
    for path, data in files.items():
        if Path(path).name in FORBIDDEN_NAMES or path.startswith(("hooks/", "skills/", "scripts/")):
            report.error(f"arquivo não permitido no pacote público: {path}")
        text = data.decode("utf-8", errors="ignore")
        for pattern in SECRET_PATTERNS:
            if pattern.search(text):
                report.error(f"possível segredo/URL assinada em {path}: /{pattern.pattern}/")


def check_icon(data: bytes, report: Report) -> None:
    text = data.decode("utf-8", errors="ignore")
    m = re.search(r'viewBox="\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)"', text)
    if not m or float(m.group(3)) != float(m.group(4)):
        report.error("ícone SVG deve ser quadrado (viewBox)")
    if len(data) > 5 * 1024 * 1024:
        report.error("ícone acima de 5 MiB")
    if re.search(r"<script|javascript:|https?://(?!www\.w3\.org|www\.corel\.com)", text, re.I):
        report.error("ícone SVG contém script ou referência externa")


def read_original(path: Path, report: Report) -> dict:
    raw = path.read_bytes()
    info: dict = {"path": path.name, "sha256": hashlib.sha256(raw).hexdigest(), "bytes": len(raw)}
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        names = sorted(n for n in archive.namelist() if not n.endswith("/"))
        info["entries"] = names
        prefix = ""
        manifest_name = next((n for n in names if n.endswith(".codex-plugin/plugin.json")), None)
        if manifest_name:
            prefix = manifest_name[: -len(".codex-plugin/plugin.json")]
        elif any(n.endswith("plugin.json") for n in names):
            manifest_name = next(n for n in names if n.endswith("plugin.json"))
            prefix = manifest_name[: -len("plugin.json")]
        if not manifest_name:
            report.error("ZIP original sem plugin.json")
            return info
        info["manifest_path"] = manifest_name
        info["manifest"] = json.loads(archive.read(manifest_name))
        info["has_mcp_declaration"] = any(n.endswith(("mcp.json", ".mcp.json")) for n in names) or "mcpServers" in info["manifest"]
        icon_rel = ((info["manifest"].get("interface") or {}).get("logo") or "./assets/monitoria-icon.svg")[2:]
        if prefix + icon_rel in names:
            info["icon_path"] = icon_rel
            info["icon_bytes"] = archive.read(prefix + icon_rel)
            info["icon_sha256"] = hashlib.sha256(info["icon_bytes"]).hexdigest()
    return info


def merge_identity(plugin: dict, original: dict, report: Report) -> dict:
    manifest = original.get("manifest") or {}
    merged = json.loads(json.dumps(plugin))
    if manifest.get("name") and manifest["name"] != plugin.get("name"):
        report.error(f"name do ZIP aprovado ({manifest['name']}) difere da fonte ({plugin.get('name')})")
    original_id = ((manifest.get("extensions") or {}).get("com.openai") or {}).get("id")
    if original_id:
        merged.setdefault("extensions", {}).setdefault("com.openai", {})["id"] = original_id
        report.note(f"id atribuído preservado do ZIP aprovado: {original_id}")
    if "interface" not in manifest:
        report.warn("ZIP aprovado não tem bloco interface; listagem vem integralmente da fonte")
    return merged


def flatten(value: object, prefix: str = "") -> dict[str, object]:
    if isinstance(value, dict):
        out: dict[str, object] = {}
        for key, child in value.items():
            out.update(flatten(child, f"{prefix}.{key}" if prefix else key))
        return out
    return {prefix: value}


def diff_fields(original_manifest: dict, updated: dict) -> list[dict]:
    a, b = flatten(original_manifest), flatten(updated)
    return [
        {"field": key, "original": a.get(key), "updated": b.get(key)}
        for key in sorted(set(a) | set(b))
        if a.get(key) != b.get(key)
    ]


def build_zip(files: dict[str, bytes]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for path in sorted(files):
            entry = zipfile.ZipInfo(path, date_time=FIXED_ZIP_DATE)
            entry.compress_type = zipfile.ZIP_DEFLATED
            entry.external_attr = 0o100644 << 16
            entry.create_system = 3
            archive.writestr(entry, files[path])
    return buffer.getvalue()


def variant_plugin(variant: str, source_plugin: dict, original: dict, report: Report) -> dict:
    approved = original["manifest"]
    if variant == "minimal":
        plugin: dict = {}
        for key, value in approved.items():
            plugin[key] = json.loads(json.dumps(value))
            if key == "version":
                plugin["version"] = source_plugin["version"]
                plugin["mcpServers"] = "./.mcp.json"
        plugin.setdefault("version", source_plugin["version"])
        plugin.setdefault("mcpServers", "./.mcp.json")
        return plugin
    return merge_identity(source_plugin, original, report)


def build_variant(variant: str, transport: str, original: dict, args, report: Report):
    source_plugin = json.loads((SOURCE / ".codex-plugin/plugin.json").read_text(encoding="utf-8"))
    mcp = json.loads((SOURCE / ".mcp.json").read_text(encoding="utf-8"))
    for server in mcp["mcpServers"].values():
        server.pop("type", None)
        if transport == "http":
            ordered = {"type": "http", **server}
            server.clear()
            server.update(ordered)
    plugin = variant_plugin(variant, source_plugin, original, report)

    icon_rel = original.get("icon_path")
    if not icon_rel:
        report.error("ZIP aprovado sem ícone legível")
        icon_rel, icon_bytes = "assets/monitoria-icon.svg", b""
    else:
        icon_bytes = original["icon_bytes"]
        source_icon = (SOURCE / icon_rel).read_bytes() if (SOURCE / icon_rel).exists() else b""
        if source_icon != icon_bytes:
            report.error(f"ícone da fonte difere do aprovado ({icon_rel})")
        plugin["interface"]["logo"] = plugin["interface"]["composerIcon"] = "./" + icon_rel

    if args.with_review:
        if not https_url(args.demo_url):
            report.error("--with-review exige --demo-url HTTPS")
        cases = json.loads(REVIEW_CASES.read_text(encoding="utf-8"))
        plugin.setdefault("extensions", {}).setdefault("com.openai", {})["review"] = {
            "test_cases": {
                "positive": cases["positive"],
                "negative": [{"description": c["description"], "prompt": c["prompt"]} for c in cases["negative"]],
            },
            "demo_recording_url": args.demo_url,
            "commerce": False,
            "commerce_description": "A integração não vende produtos nem processa pagamentos; apenas consulta dados operacionais.",
        }

    diff = diff_fields(original["manifest"], plugin)
    allowed = set(VARIANT_ALLOWED_DIFF[variant])
    if args.with_review:
        allowed |= {row["field"] for row in diff if row["field"].startswith("extensions.com.openai.review.")}
    extra = [row["field"] for row in diff if row["field"] not in allowed]
    if extra:
        report.error(f"variante {variant} altera campos aprovados fora da lista permitida: {extra}")

    files = {
        ".codex-plugin/plugin.json": (json.dumps(plugin, ensure_ascii=False, indent=2) + "\n").encode("utf-8"),
        ".mcp.json": (json.dumps(mcp, ensure_ascii=False, indent=2) + "\n").encode("utf-8"),
        icon_rel: icon_bytes,
    }
    validate_manifest(plugin, mcp, files, report)
    scan_secrets({k: v for k, v in files.items() if k.endswith(".json")}, report)
    check_icon(icon_bytes, report)
    unexpected = set(files) - ALLOWED_FILES - {icon_rel}
    if unexpected:
        report.error(f"arquivos inesperados: {sorted(unexpected)}")
    return files, plugin, diff


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--original", type=Path, default=DEFAULT_ORIGINAL, help="ZIP 1.0.2 aprovado (somente leitura)")
    parser.add_argument("--variant", choices=sorted(VARIANT_ALLOWED_DIFF), help="gera só uma variante")
    parser.add_argument("--transport", choices=["http", "none"], default="http", help="type do servidor no .mcp.json")
    parser.add_argument("--with-review", action="store_true", help="embute review.test_cases (exige --demo-url)")
    parser.add_argument("--demo-url", help="URL HTTPS acessível do vídeo de demonstração")
    parser.add_argument("--check-only", action="store_true", help="valida sem gravar artefatos")
    args = parser.parse_args()
    report = Report()

    original = read_original(args.original, report)
    if "manifest" not in original:
        print("ERRO: ZIP aprovado ilegível")
        return 1
    if original.get("has_mcp_declaration"):
        report.warn("ZIP aprovado já declarava MCP; confira a chave do servidor antes do envio")

    tools = set(public_tool_names())
    if len(tools) != 17:
        report.error(f"esperadas 17 ferramentas públicas, encontradas {len(tools)}")
    cases = json.loads(REVIEW_CASES.read_text(encoding="utf-8"))
    if len(cases["positive"]) < 5 or len(cases["negative"]) < 3:
        report.error("são necessários 5 casos positivos e 3 negativos")
    for case in cases["positive"]:
        for tool in case["tools_triggered"]:
            if tool not in tools:
                report.error(f"caso positivo cita ferramenta inexistente: {tool}")

    builds = [(args.variant, args.transport)] if args.variant else CANONICAL_BUILDS
    outputs = []
    for variant, transport in builds:
        files, plugin, diff = build_variant(variant, transport, original, args, report)
        payload = build_zip(files)
        name = f"monitoria-openai-plugin-{plugin['version']}-{variant}-{'http' if transport == 'http' else 'notype'}.zip"
        outputs.append({
            "zip": name, "variant": variant, "transport_type": "http" if transport == "http" else None,
            "payload": payload, "sha256": hashlib.sha256(payload).hexdigest(), "bytes": len(payload),
            "entries": [
                {"path": path, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}
                for path, data in sorted(files.items())
            ],
            "original_vs_updated": diff,
        })

    report.note(f"ícone aprovado preservado byte a byte (sha256 {original.get('icon_sha256')})")
    for line in report.notes:
        print(f"nota: {line}")
    for line in report.warnings:
        print(f"aviso: {line}")
    for line in report.errors:
        print(f"ERRO: {line}")
    if report.errors:
        print(f"{len(report.errors)} erro(s); nenhum artefato gravado.")
        return 1

    for out in outputs:
        changed = ", ".join(row["field"] for row in out["original_vs_updated"])
        print(f"OK {out['zip']} sha256={out['sha256']} bytes={out['bytes']} altera=[{changed}]")
    if args.check_only:
        return 0
    if args.variant or args.with_review:
        target = ARTIFACTS / "custom"
    else:
        target = ARTIFACTS
        for stale in ARTIFACTS.glob("monitoria-openai-plugin-*.zip"):
            stale.unlink()
    target.mkdir(parents=True, exist_ok=True)
    for out in outputs:
        (target / out["zip"]).write_bytes(out["payload"])
    (target / "SHA256SUMS").write_text("".join(f"{o['sha256']}  {o['zip']}\n" for o in outputs), encoding="utf-8")
    inventory = {
        "format": "codex-compatibility (.codex-plugin/plugin.json + .mcp.json)",
        "review_embedded": bool(args.with_review),
        "original": {k: original[k] for k in ("path", "sha256", "bytes", "entries", "has_mcp_declaration") if k in original},
        "original_icon_sha256": original.get("icon_sha256"),
        "variants": [{k: v for k, v in o.items() if k != "payload"} for o in outputs],
        "warnings": report.warnings,
    }
    (target / "INVENTORY.json").write_text(json.dumps(inventory, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"artefatos gravados em {target.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
