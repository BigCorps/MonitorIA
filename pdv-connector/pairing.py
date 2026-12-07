"""Pairing-only client flow; no Firebird credentials in the enrollment form.

The injected transport must use the dedicated PDV HTTPS endpoint and authenticate
the server. The injected vault must commit identity + credential atomically under
a Windows service account ACL. No network or vault implementation is implied.
"""
from control import Scope, exact, string
import re

class PairingFlow:
    def __init__(self, transport, vault):
        self.transport, self.vault = transport, vault

    def pair(self, code):
        if self.vault.has_identity():
            raise ValueError("installation_already_linked")
        if not isinstance(code, str) or not re.fullmatch(r"[A-Za-z0-9-]{8,40}", code.strip()):
            raise ValueError("invalid_pairing_code")
        # No address, password, terminal, organization or database in this request.
        receipt = self.transport.redeem({"code": code.strip()})
        exact(receipt, ("scope", "credential"))
        scope = Scope.parse(receipt["scope"])
        credential = string(receipt["credential"], 512)
        if len(credential) < 32:
            raise ValueError("invalid_installation_credential")
        # Implement recovery of a consumed code on vault/transport failure in
        # production using an installation-bound enrollment idempotency key.
        self.vault.save_identity(scope, credential)
        return {"state": "waiting_configuration", "connectorId": scope.connector_id}
