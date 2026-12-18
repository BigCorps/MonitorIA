"""Run only with a fresh 60s synthetic signed URL piped by a trusted fixture.
No key, URL, private object name or error body is printed.
"""
import base64
import hashlib
import json
import sys
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit, parse_qs

from video_audit_client import NoRedirect


def probe(url):
    u = urlsplit(url)
    local = u.hostname == "127.0.0.1" and u.scheme == "http"
    if (not (local or (u.scheme == "https" and u.hostname.endswith(".supabase.co")))
            or u.username or u.password or u.fragment or ".." in u.path or "%" in u.path
            or not u.path.startswith((("" if local else "/storage/v1") + "/object/sign/audit-synthetic/"))
            or not u.path.endswith(".mp4")):
        raise ValueError("synthetic_only")
    token, = parse_qs(u.query)["token"]
    payload = token.split(".")[1]
    claims = json.loads(base64.urlsafe_b64decode(payload+"="*(-len(payload)%4)))
    if claims["exp"]-claims["iat"] != 60 or not 0 < claims["exp"]-time.time() <= 65:
        raise ValueError("not_fresh")

    def get(phase, extra=None):
        req = urllib.request.Request(url, headers=extra or {})
        try:
            res = urllib.request.build_opener(NoRedirect).open(req, timeout=15)
        except urllib.error.HTTPError as e:
            res = e
        with res:
            body = res.read(2_000_001)
            hit = res.headers.get("cf-cache-status", "").upper() == "HIT"
            print(json.dumps(dict(phase=phase, status=res.status, cache_hit=hit,
                                  bytes=len(body), at=time.time()-claims["exp"])), flush=True)
            if phase.startswith("expired"):
                error = json.loads(body)
                message = str(error.get("message", "")).lower()
                return (res.status in (400, 401, 403) and
                        ("expir" in message or '"exp" claim timestamp check failed' in message))
            if not (res.status == (206 if extra else 200) and
                    res.headers.get_content_type() == "video/mp4" and 0 < len(body) <= 2_000_000):
                raise ValueError("unexpected_response")
            return body
    original = get("cold")
    if b"ftyp" not in original[:32] or get("warm") != original:
        raise ValueError("file_changed")
    if get("resume", {"Range":"bytes=5-"}) != original[5:]:
        raise ValueError("invalid_range")
    print("sha256", hashlib.sha256(original).hexdigest(), flush=True)
    time.sleep(max(0, claims["exp"]+2-time.time()))
    denied = [get("expired_warm"), get("expired_range", {"Range":"bytes=5-"}),
              get("expired_revalidate", {"Cache-Control":"no-cache"})]
    if not all(denied):
        raise ValueError("expiry_not_enforced")


if __name__ == "__main__":
    try:
        probe(sys.stdin.readline().strip())
    except Exception:
        sys.exit("Teste inconclusivo ou acesso após expiração. Manter assinatura desativada.")
