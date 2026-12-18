"""Local visual review for authorized, integrity-checked MonitorIA evidence."""
import fcntl
import json
import math
import os
import re
import subprocess
import tempfile
from collections import defaultdict
from contextlib import contextmanager
from datetime import timedelta
from pathlib import Path
from uuid import UUID

from video_audit_client import durable_json, file_digest, obtain, record_visual
from video_audit_manifest import FIELDS, SCOPE, ZONE, fingerprint, instant, operation

SIDES = {"esquerda", "direita", "ambos", "não visível", "inconclusivo"}
PRODUCT_ACTIONS = {"apresentado", "manuseado", "aproximado_do_leitor", "ensacado", "devolvido"}
CONCLUSIONS = {
    "Análise confirmada", "Análise corrigida", "Falso positivo",
    "Divergência confirmada por evidências", "Situação adversa identificada",
    "Evidência insuficiente", "Pendente de conclusão",
}


def private_dir(path):
    path = Path(path).absolute()
    if path.resolve() != path:
        raise PermissionError("unsafe_directory")
    path.mkdir(mode=0o700, exist_ok=True)
    if not path.is_dir() or path.stat().st_uid != os.getuid() or path.stat().st_mode & 0o077:
        raise PermissionError("private_directory_required")
    return path


def verify_video(path, item):
    path = Path(path)
    if (path.is_symlink() or not path.is_file() or path.stat().st_mode & 0o077
            or path.stat().st_uid != os.getuid() or path.stat().st_size != item["bytes"]
            or file_digest(path) != item["sha256"]):
        raise ValueError("invalid_evidence")
    return path


def probe_duration(path):
    result = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
         "stream=duration:format=duration", "-of", "json", str(path)],
        capture_output=True, check=True, text=True,
    )
    meta = json.loads(result.stdout)
    stream, = meta["streams"]
    seconds = stream.get("duration")
    if seconds in (None, "N/A"):
        seconds = meta["format"].get("duration")
    if seconds in (None, "N/A") or not math.isfinite(float(seconds)):
        raise ValueError("invalid_duration")
    duration = round(float(seconds) * 1000)
    if duration <= 0:
        raise ValueError("invalid_duration")
    return duration


def extract_frames(path, item, root, *, start_ms=0, end_ms=None, every_ms=2000):
    """Full frame PNGs and actual decoded timestamps, relative to first frame."""
    path = verify_video(path, item)
    duration_ms = probe_duration(path)
    end_ms = duration_ms if end_ms is None else end_ms
    if (any(type(v) is not int for v in (start_ms, end_ms, every_ms))
            or not 0 <= start_ms < end_ms <= duration_ms or every_ms <= 0):
        raise ValueError("invalid_window")
    directory = private_dir(root)
    # A complete pass includes finer sampling close to the end as well.
    final = private_dir(directory / f"{UUID(item['file_id'])}-{start_ms}-{end_ms}-{every_ms}")
    destination = final / "index.json"
    if destination.exists() and not destination.is_symlink():
        saved = json.loads(destination.read_text())
        if (saved.get("file_id") == item["file_id"] and saved.get("sha256") == item["sha256"]
                and saved.get("frames") and all(
                    re.fullmatch(r"frame-[0-9]{9}\.png", entry["file"])
                    and (final / entry["file"]).is_file() and not (final / entry["file"]).is_symlink()
                    for entry in saved["frames"]
                )):
            return destination
    lo, hi, step = (v / 1000 for v in (start_ms, end_ms, every_ms))
    tail = max(lo, hi - min(step, 0.5))
    select = (
        f"between(t,{lo},{hi})*(isnan(prev_selected_t)"
        f"+gte(t-prev_selected_t+0.000001,{step})+gte(t,{tail}))"
    )
    with tempfile.TemporaryDirectory(dir=directory) as temp:
        work = Path(temp)
        result = subprocess.run(
            ["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "info", "-xerror",
             "-i", str(path), "-an", "-map", "0:v:0", "-vf",
             f"setpts=PTS-STARTPTS,select='{select}',showinfo", "-fps_mode", "passthrough",
             "-threads", "1", str(work / "frame-%09d.png")],
            capture_output=True, check=True, text=True,
        )
        times = [round(float(t) * 1000) for t in re.findall(
            r"\bn:\s*\d+\s+pts:\s*-?\d+\s+pts_time:([-\deE.+]+)", result.stderr
        )]
        files = sorted(work.glob("frame-*.png"))
        if len(times) != len(files) or not files:
            raise ValueError("no_frames_in_window")
        index = []
        for src, offset in zip(files, times):
            dest = final / src.name
            src.chmod(0o600)
            os.replace(src, dest)
            index.append(dict(offset_ms=offset, file=dest.name))
        durable_json(destination, dict(
            file_id=item["file_id"], sha256=item["sha256"], duration_ms=duration_ms,
            frames=index,
        ))
        return destination


def evidence(item, offset_ms):
    # The absolute clock follows the clip's origin metadata. Keep the exact
    # visual offset as the primary reference if camera timing is uncertain.
    estimate = instant(item["starts_at"]) + timedelta(milliseconds=offset_ms)
    return dict(file_id=item["file_id"], sha256=item["sha256"], camera_id=item["camera_id"],
                part_index=item["part_index"], offset_ms=offset_ms,
                horario_estimado=estimate.astimezone(ZONE).isoformat(timespec="milliseconds"))


def review_view(item):
    """Remove terminal mapping and sale join IDs from views for visual work."""
    return {k: item[k] for k in (*SCOPE, "kind", "file_id", "sha256", "part_index", "starts_at", "ends_at")}


def validate_note(note, item, path):
    duration = probe_duration(verify_video(path, item))
    if set(note) != {"sha256", "cobertura", "terminal", "registros", "limitacao"}:
        raise ValueError("invalid_visual_fields")
    if note["sha256"] != item["sha256"] or note["cobertura"] not in ("suficiente", "parcial"):
        raise ValueError("invalid_visual_scope")
    if not isinstance(note["limitacao"], str) or (note["cobertura"] == "parcial" and not note["limitacao"].strip()):
        raise ValueError("limitation_required")
    terminal = note["terminal"]
    if set(terminal) != {"lado", "referencia", "offset_ms"} or terminal["lado"] not in SIDES:
        raise ValueError("invalid_terminal")
    references = [terminal]
    if not isinstance(note["registros"], list) or not note["registros"]:
        raise ValueError("observations_required")
    ids = set()
    for row in note["registros"]:
        if set(row) != {"id", "offset_ms", "acao", "descricao"}:
            raise ValueError("invalid_observation")
        if not isinstance(row["id"], str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,48}", row["id"]):
            raise ValueError("invalid_observation_id")
        if row["id"] in ids or not isinstance(row["acao"], str) or not row["acao"].strip():
            raise ValueError("invalid_observation")
        ids.add(row["id"])
        references.append(row)
    for row in references:
        description = row.get("descricao", row.get("referencia"))
        if (type(row["offset_ms"]) is not int or not 0 <= row["offset_ms"] < duration
                or not isinstance(description, str) or not description.strip()):
            raise ValueError("invalid_reference")
    blob = json.dumps(note, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    if not 24 <= len(blob) <= 8000:
        raise ValueError("note_exceeds_mcp_limits")
    return blob, sorted({row["offset_ms"] for row in references})


def reconcile(items, notes, tracks, *, identity_complete, reason):
    """Merge only explicitly linked views of the same product; avoid guessing."""
    rows = {}
    for item in items:
        for row in notes[item["file_id"]]["registros"]:
            if row["acao"] in PRODUCT_ACTIONS:
                key = (item["file_id"], row["id"])
                rows[key] = dict(row, evidencia=evidence(item, row["offset_ms"]))
    used, products, ids = set(), [], set()
    for track in tracks:
        if set(track) != {"id", "referencias", "justificativa"}:
            raise ValueError("invalid_track")
        refs = [tuple(ref) for ref in track["referencias"]]
        if (not isinstance(track["id"], str) or not track["id"].strip() or track["id"] in ids
                or not refs or len(refs) != len(set(refs))
                or any(ref not in rows or ref in used for ref in refs)
                or not isinstance(track["justificativa"], str) or not track["justificativa"].strip()):
            raise ValueError("invalid_track")
        ids.add(track["id"])
        used.update(refs)
        products.append(dict(id=track["id"], justificativa=track["justificativa"],
                             observacoes=[rows[ref] for ref in refs]))
    is_sale = items[0]["kind"] == "sale"
    indexes = sorted(item["part_index"] for item in items) if is_sale else []
    parts_ok = not is_sale or (all(item["part_count"] == len(items) for item in items)
                               and indexes == list(range(len(items)))
                               and len({(i["zone_id"], i["analysis_zone_id"]) for i in items}) == 1)
    ends_at = instant(items[0]["ends_at"])
    gaps = False
    for item in items[1:]:
        gaps |= instant(item["starts_at"]) > ends_at
        ends_at = max(ends_at, instant(item["ends_at"]))
    coverage = all(n["cobertura"] == "suficiente" for n in notes.values())
    complete = type(identity_complete) is bool and identity_complete and coverage and parts_ok and not gaps and used == rows.keys()
    if not isinstance(reason, str) or not reason.strip():
        raise ValueError("count_basis_required")
    terminals = [dict(notes[i["file_id"]]["terminal"],
                      evidencia=evidence(i, notes[i["file_id"]]["terminal"]["offset_ms"])) for i in items]
    seen_sides = {r["lado"] for r in terminals} - {"não visível", "inconclusivo"}
    if len(seen_sides) == 1 and "ambos" not in seen_sides:
        terminal = next(iter(seen_sides))
    else:
        terminal = "inconclusivo"
    return dict(contagem_visual=len(products) if complete else None, produtos=products,
                cobertura_suficiente=coverage, partes_completas=parts_ok, lacuna_entre_videos=gaps,
                justificativa=reason, terminal_visual=terminal, terminais=terminals,
                observacoes_sem_vinculo=[row for ref, row in rows.items() if ref not in used])


class Review:
    """Resume with a fixed audit ID and immutable checkpoints in a private folder."""
    def __init__(self, root, audit_id, agent, manifest, files=None):
        if agent not in ("codex", "claude"):
            raise ValueError("invalid_agent")
        self.root = private_dir(root)
        self.audit_id = str(UUID(audit_id))
        self.agent = agent
        self.run = private_dir(private_dir(self.root / agent) / self.audit_id)
        self.ledger = private_dir(self.run / "review")
        self.groups = defaultdict(list)
        allowed = {f["file_id"]: f for f in manifest["files"]}
        for item in manifest["files"] if files is None else files:
            if allowed.get(item["file_id"]) != item:
                raise ValueError("outside_manifest")
            self.groups[operation(item)].append({k: item[k] for k in FIELDS})
        for group in self.groups.values():
            group.sort(key=lambda f: (f["starts_at"], f["file_id"]))
        with self._locked():
            self._save(self.ledger / "run.json", dict(
                manifest_sha256=fingerprint(manifest), groups={k: [i["file_id"] for i in v]
                                                             for k, v in sorted(self.groups.items())}))

    @staticmethod
    def _read(path):
        if path.is_symlink():
            raise PermissionError("unsafe_checkpoint")
        return json.loads(path.read_text()) if path.exists() else None

    @contextmanager
    def _locked(self):
        fd = os.open(self.ledger / "review.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "r+") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            yield

    def _save(self, path, value):
        saved = self._read(path)
        if saved is not None and saved != value:
            raise ValueError("immutable_checkpoint")
        if saved is None:
            durable_json(path, value)
        return value

    def _case(self, key):
        return private_dir(self.ledger / key)

    def cases(self):
        return {key: [review_view(i) for i in items] for key, items in self.groups.items()}

    def acquire(self, key, file_id, call, delivery_key):
        item = self._item(key, file_id)
        return obtain(call, self.root, self.agent, self.audit_id,
                      {k: item[k] for k in SCOPE}, item["kind"], item, delivery_key=delivery_key)

    def _item(self, key, file_id):
        return next(item for item in self.groups[key] if item["file_id"] == file_id)

    def inspect(self, key, file_id, path, **window):
        return extract_frames(path, self._item(key, file_id), self._case(key), **window)

    def save_visual(self, key, file_id, path, note, call):
        item = self._item(key, file_id)
        observation, checkpoints = validate_note(note, item, path)
        camera = {k: item[k] for k in SCOPE}
        with self._locked():
            case = self._case(key)
            self._save(case / (file_id + ".draft.json"), note)
            record_visual(call, camera, item["kind"], self.audit_id, item, Path(path), observation,
                          checkpoints, root=self.root, agent=self.agent)
            self._save(case / (file_id + ".visual.json"), note)

    def resume_visual(self, key, file_id, call, delivery_key):
        with self._locked():
            case = self._case(key)
            done = self._read(case / (file_id + ".visual.json"))
            draft = self._read(case / (file_id + ".draft.json"))
        if done is not None:
            return True
        if draft is None:
            return False
        path, _ = self.acquire(key, file_id, call, delivery_key)
        self.save_visual(key, file_id, path, draft, call)
        return True

    def finalize_visual(self, key, tracks, *, identity_complete, reason, terminal_required=False):
        with self._locked():
            case = self._case(key)
            items = self.groups[key]
            notes = {i["file_id"]: self._read(case / (i["file_id"] + ".visual.json")) for i in items}
            if any(n is None for n in notes.values()):
                raise PermissionError("visual_review_pending")
            summary = reconcile(items, notes, tracks, identity_complete=identity_complete, reason=reason)
            summary["terminal_necessario"] = bool(terminal_required)
            summary["evidencias"] = [
                dict(evidence(i, row["offset_ms"]), acao=row["acao"], descricao=row["descricao"])
                for i in items for row in notes[i["file_id"]]["registros"]
            ]
            summary["limitacoes"] = [n["limitacao"] for n in notes.values() if n["limitacao"].strip()]
            return self._save(case / "independent.json", summary)

    def context(self, key, load_original, call=None):
        """Only invoke the loaders once the independent case is sealed locally."""
        with self._locked():
            case = self._case(key)
            summary = self._read(case / "independent.json")
            if summary is None:
                raise PermissionError("visual_review_pending")
            items = self.groups[key]
            if items[0]["kind"] == "sale" and summary["partes_completas"] and call is not None:
                file = items[0]
                if self._read(case / "fiscal.json") is None:
                    args = {k: file[k] for k in (*SCOPE, "kind", "file_id")}
                    result = call("get_evidence", dict(args, audit_id=self.audit_id, action="fiscal"))
                    row, = result["files"]
                    if row["file_id"] != file["file_id"] or row.get("fiscal") is None:
                        raise PermissionError("invalid_fiscal_response")
                    self._save(case / "fiscal.json", row["fiscal"])
            if self._read(case / "original.json") is None:
                original = load_original(items)
                if not isinstance(original, dict) or not original:
                    raise ValueError("original_result_required")
                self._save(case / "original.json", original)
            return dict(fiscal=self._read(case / "fiscal.json"), original=self._read(case / "original.json"),
                        terminais_associados=sorted({i["terminal_id"] for i in items if i["terminal_id"]}))

    def compare(self, key, classification, explanation, *, terminal_mapping=None):
        with self._locked():
            case = self._case(key)
            visual, original = (self._read(case / name) for name in ("independent.json", "original.json"))
            if visual is None or original is None:
                raise PermissionError("comparison_pending")
            if classification not in CONCLUSIONS or not isinstance(explanation, str) or not explanation.strip():
                raise ValueError("classification_required")
            uncertain = (not visual["cobertura_suficiente"] or visual["contagem_visual"] is None
                         or (visual["terminal_necessario"] and visual["terminal_visual"] == "inconclusivo"))
            if uncertain and classification not in ("Evidência insuficiente", "Pendente de conclusão"):
                raise ValueError("inconclusive_review")
            if (classification == "Divergência confirmada por evidências"
                    and self.groups[key][0]["kind"] == "sale"
                    and self._read(case / "fiscal.json") is None):
                raise PermissionError("fiscal_review_pending")
            match = None
            if terminal_mapping is not None:
                if (set(terminal_mapping) != {"lado", "terminal_id", "fonte"}
                        or visual["terminal_visual"] not in {"esquerda", "direita"}
                        or terminal_mapping["lado"] != visual["terminal_visual"]
                        or any(not isinstance(terminal_mapping[k], str) or not terminal_mapping[k].strip()
                               for k in ("terminal_id", "fonte"))):
                    raise ValueError("invalid_terminal_mapping")
                associated = {i["terminal_id"] for i in self.groups[key] if i["terminal_id"]}
                if associated:
                    match = terminal_mapping["terminal_id"] in associated
            if (visual["terminal_necessario"] and terminal_mapping is None
                    and classification not in ("Evidência insuficiente", "Pendente de conclusão")):
                raise ValueError("terminal_mapping_required")
            if match is False and classification == "Análise confirmada":
                raise ValueError("terminal_mismatch")
            return self._save(case / "comparison.json", dict(
                classificacao=classification, justificativa=explanation,
                terminal_conferido=terminal_mapping, terminal_corresponde=match,
            ))

    def mark_unavailable(self, key, reason):
        if not isinstance(reason, str) or not reason.strip():
            raise ValueError("limitation_required")
        with self._locked():
            self._save(self._case(key) / "unavailable.json", dict(limite=reason))

    def report(self):
        cases = []
        with self._locked():
            for key, items in sorted(self.groups.items()):
                case = self._case(key)
                visual = self._read(case / "independent.json")
                original = self._read(case / "original.json")
                comparison = self._read(case / "comparison.json")
                unavailable = self._read(case / "unavailable.json")
                confirmed = [i["file_id"] for i in items if (case / (i["file_id"] + ".visual.json")).exists()]
                scope = {k: items[0][k] for k in SCOPE}
                if comparison is None:
                    classification = "Evidência insuficiente" if unavailable and visual is None else "Pendente de conclusão"
                    comparison = dict(classificacao=classification)
                    if unavailable and visual is None:
                        comparison["justificativa"] = unavailable["limite"]
                cases.append(dict(
                    id=key, escopo=scope, arquivos=[i["file_id"] for i in items],
                    visual=visual, original=original, fiscal_consultado=(case / "fiscal.json").exists(),
                    comparacao=comparison, arquivos_revisados=confirmed,
                    terminais_associados=sorted({i["terminal_id"] for i in items if visual and i["terminal_id"]}),
                ))
        totals = defaultdict(int)
        for case in cases:
            totals[case["comparacao"]["classificacao"]] += 1
        return dict(auditoria_id=self.audit_id, agente=self.agent, casos=cases,
                    totais=dict(classificacoes=dict(totals), arquivos_revisados=sum(
                        len(case["arquivos_revisados"]) for case in cases)))
