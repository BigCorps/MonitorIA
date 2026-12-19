"""Local PDV control-plane contract (transport and Windows persistence injected).
No camera Agent tokens, SQL strings, shell commands or secrets in remote config.
Not a deployed API. A production transport must authenticate every response.
"""
from dataclasses import dataclass
from datetime import datetime, timezone
from ipaddress import ip_address
from uuid import UUID
import re

def uid(value):
    if not isinstance(value, str):
        raise ValueError("invalid id")
    return str(UUID(value))

def integer(value, low, high):
    if type(value) is not int or not low <= value <= high:
        raise ValueError("invalid integer")
    return value

def string(value, maximum):
    if not isinstance(value, str) or not value.strip() or len(value) > maximum or any(ord(c)<32 for c in value):
        raise ValueError("invalid text")
    return value

def exact(value, keys):
    if not isinstance(value, dict) or set(value) != set(keys):
        raise ValueError("unexpected fields")

def parse_session_terminal_map(value, allowed):
    """Optional, authenticated per-installation mapping for multiple shifts.
    Every bound terminal must be represented; unlisted sessions are not aliases.
    """
    if not isinstance(value, dict) or not 1 <= len(value) <= 16:
        raise ValueError("invalid_session_terminal_map")
    if any(not isinstance(s, str) or not re.fullmatch(r"[1-9][0-9]{0,9}", s)
           or int(s)>2147483647 or not isinstance(t,str) or t not in allowed
           for s,t in value.items()) or set(value.values()) != set(allowed):
        raise ValueError("invalid_session_terminal_map")
    return dict(value)

@dataclass(frozen=True)
class Scope:
    connector_id: str
    organization_id: str
    site_id: str

    @classmethod
    def parse(cls, value):
        exact(value, ("connectorId", "organizationId", "siteId"))
        return cls(*(uid(value[k]) for k in ("connectorId", "organizationId", "siteId")))

def parse_config(value):
    keys=("provider", "host", "port", "database", "driver", "charset", "pollSeconds", "bindings", "adapterRevision")
    exact(value, keys+("sessionTerminalMap",) if isinstance(value,dict) and "sessionTerminalMap" in value else keys)
    if value["provider"] != "syndata" or value["driver"] not in ("legacy", "modern"):
        raise ValueError("unsupported provider")
    host = string(value["host"], 253)
    # Initial pilot explicitly accepts loopback or RFC1918 LAN addresses.
    # Do not resolve arbitrary DNS names or allow a remotely chosen internet host.
    if host != "localhost":
        import ipaddress
        address = ip_address(host)
        allowed = ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "127.0.0.0/8")
        if not any(address in ipaddress.ip_network(net) for net in allowed):
            raise ValueError("host outside approved LAN")
    bindings = value["bindings"]
    if not isinstance(bindings, list) or not 1 <= len(bindings) <= 2:
        raise ValueError("invalid terminal count")
    seen_terminals, seen_zones, clean = set(), set(), []
    for b in bindings:
        exact(b, ("terminalId", "cameraId", "zoneId"))
        terminal, camera, zone = string(b["terminalId"], 60), uid(b["cameraId"]), uid(b["zoneId"])
        if terminal in seen_terminals or (camera, zone) in seen_zones:
            raise ValueError("duplicate terminal or zone")
        seen_terminals.add(terminal)
        seen_zones.add((camera, zone))
        clean.append({"terminalId": terminal, "cameraId": camera, "zoneId": zone})
    if len({b["cameraId"] for b in clean}) != 1:
        raise ValueError("pilot requires a single camera")
    charset = string(value["charset"], 30)
    if charset not in ("UTF8", "WIN1252", "ISO8859_1", "NONE"):
        raise ValueError("unsupported charset")
    database = string(value["database"], 512)
    # DSN must never carry additional options or a host override.
    if "@" in database or "?" in database or ";" in database or (":" in database and not (len(database)>3 and database[1]==":" and database[2] in "/\\"
            and database[0].isalpha() and ":" not in database[2:])):
        raise ValueError("invalid local database alias or path")
    config={"provider": "syndata", "host": host, "port": integer(value["port"], 1, 65535),
            "database": database, "driver": value["driver"], "charset": charset,
            "pollSeconds": integer(value["pollSeconds"], 10, 300),
            "bindings": clean, "adapterRevision": string(value["adapterRevision"], 80)}
    if "sessionTerminalMap" in value:
        config["sessionTerminalMap"]=parse_session_terminal_map(value["sessionTerminalMap"],seen_terminals)
    return config

class Control:
    """Local state, not an authorization boundary for backend resources.
    Scope comes from a successful dedicated PDV pairing, not operator input.
    Caller must restore scope/revision/pause from protected durable storage and
    persist accepted state atomically before running any side effects.
    """
    def __init__(self, scope, revision=0, config=None, paused=True):
        self.scope = scope
        self.revision = integer(revision, 0, 2**53-1)
        self.config = parse_config(config) if config is not None else None
        self.paused = paused is not False
        self.lease_until = None

    def accept(self, envelope, now):
        # Only invoke with authenticated control response for this installation.
        exact(envelope, ("scope", "revision", "config", "paused", "leaseUntil"))
        if Scope.parse(envelope["scope"]) != self.scope:
            raise ValueError("scope mismatch")
        revision = integer(envelope["revision"], 1, 2**53-1)
        if revision < self.revision:
            raise ValueError("stale revision")
        config = parse_config(envelope["config"]) if envelope["config"] is not None else None
        paused = envelope["paused"]
        if type(paused) is not bool or (not paused and config is None):
            raise ValueError("invalid pause state")
        lease = datetime.fromisoformat(string(envelope["leaseUntil"], 40).replace("Z", "+00:00"))
        if now.tzinfo is None or lease.tzinfo is None or not 0 < (lease-now).total_seconds() <= 900:
            raise ValueError("invalid lease")
        if revision == self.revision and (config != self.config or paused != self.paused):
            raise ValueError("revision conflict")
        self.revision, self.config, self.paused, self.lease_until = revision, config, paused, lease

    def can_sync(self, now, *, credentials_present, adapter_ready):
        return bool(self.config and not self.paused and self.lease_until and
                    now.tzinfo is not None and now < self.lease_until and
                    credentials_present is True and adapter_ready is True)

    def status(self, now, *, credentials_present, adapter_ready):
        if self.paused:
            state = "paused" if self.config else "waiting_configuration"
        elif not self.lease_until or now >= self.lease_until:
            state = "control_unavailable"
        elif not credentials_present:
            state = "waiting_local_credentials"
        elif not adapter_ready:
            state = "waiting_adapter"
        else:
            state = "ready"  # not evidence of successful Firebird synchronization
        return {"connectorId": self.scope.connector_id, "revision": self.revision,
                "state": state, "terminalCount": len(self.config["bindings"]) if self.config else 0}

# Pairing UI must submit only the one-time code to a dedicated PDV pairing
# endpoint. Backend issues an installation-specific identity and credential.
# A production secret vault and authenticated HTTP transport are required;
# the state machine intentionally does not create or store bearer tokens.
