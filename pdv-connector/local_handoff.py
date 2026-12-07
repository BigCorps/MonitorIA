"""Framing/validation for a local privileged handoff. No camera secrets.
The Windows pipe host and client must authenticate each other before invoking
these functions. The server stores only the module-scoped identity via DPAPI.
"""
import json
import re
from control import Scope, exact

MAX_HANDOFF=4096

def parse_identity(data):
    if not isinstance(data,bytes) or not 0<len(data)<=MAX_HANDOFF:
        raise ValueError("invalid_handoff_size")
    value=json.loads(data.decode("utf-8"))
    exact(value,("scope","credential"))
    scope=Scope.parse(value["scope"])
    credential=value["credential"]
    if not isinstance(credential,str) or not re.fullmatch(r"mtp_[A-Za-z0-9_-]{43}",credential):
        raise ValueError("invalid_module_credential")
    return scope,credential

def accept_identity(vault,data):
    scope,credential=parse_identity(data)
    if vault.has_identity():
        existing=vault.identity()
        if existing!=(scope,credential):
            raise ValueError("identity_conflict")
    else:
        vault.save_identity(scope,credential)
    return b"OK"

def serialize_identity(scope,credential):
    from windows_vault import scope_dict
    data=json.dumps({"scope":scope_dict(scope),"credential":credential},separators=(",",":")).encode()
    parse_identity(data)
    return data
