"""Authenticated HTTPS transport for the separately scoped PDV credential.
No redirects, no raw error bodies in logs, no camera token in worker.
"""
import json
import ssl
import urllib.request
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
import re

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

class ModuleTransport:
    def __init__(self, base_url, credential, *, timeout=10):
        parsed=urlsplit(base_url)
        if parsed.scheme!="https" or parsed.netloc not in ("monitoria.cam","www.monitoria.cam","vip.monitoria.cam") or parsed.path not in ("","/") or parsed.query or parsed.fragment:
            raise ValueError("invalid backend")
        if not isinstance(credential,str) or not re.fullmatch(r"mtp_[A-Za-z0-9_-]{43}",credential):
            raise ValueError("invalid module credential")
        origin="https://www.monitoria.cam" if parsed.hostname=="monitoria.cam" else base_url.rstrip("/")
        self.url=origin+"/api/agent/pdv-module"
        self.credential=credential
        self.timeout=timeout
        self.opener=urllib.request.build_opener(NoRedirect(), urllib.request.HTTPSHandler(context=ssl.create_default_context()))

    def _post(self, payload):
        request=urllib.request.Request(self.url, data=json.dumps(payload,separators=(",",":")).encode(),
            headers={"Authorization":"Bearer "+self.credential,"Content-Type":"application/json","Accept":"application/json"},
            method="POST")
        try:
            with self.opener.open(request,timeout=self.timeout) as response:
                if response.status!=200:
                    raise RuntimeError("backend_rejected")
                raw=response.read(32769)
                if len(raw)>32768:
                    raise RuntimeError("response_too_large")
                result=json.loads(raw)
                if not isinstance(result,dict):
                    raise RuntimeError("invalid_response")
                return result
        except (HTTPError,URLError,TimeoutError,ValueError,OSError):
            raise RuntimeError("backend_unavailable_or_rejected") from None

    def control(self):
        return self._post({"action":"control"})

    def ready(self, config_revision):
        reply=self._post({"action":"ready","configRevision":config_revision})
        if reply.get("ok") is not True:
            raise RuntimeError("preflight_not_accepted")

    def ingest(self, config_revision, revision, receipt):
        return self._post({"action":"ingest","configRevision":config_revision,
                           "revision":revision,"receipt":receipt})

def deliver_one(store, transport, config_revision, *, authorized):
    """Delete only after an exact committed receipt acknowledgement."""
    if authorized is not True:
        return False
    entry=store.pending()
    if entry is None:
        return False
    seq,sale_id,revision,receipt=entry
    reply=transport.ingest(config_revision,revision,receipt)
    if reply.get("ok") is not True or reply.get("saleId")!=sale_id or type(reply.get("revision")) is not int or reply["revision"]!=revision:
        raise RuntimeError("invalid_acknowledgement")
    if not store.acknowledge(seq,sale_id,revision):
        raise RuntimeError("local_queue_changed")
    return True
