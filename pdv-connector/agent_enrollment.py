"""Agent-hosted PDV module enrollment contract.

Server must authenticate the paired Agent, authorize PDV at its site and issue a
separate module-scoped credential. Never pass the camera credential to the PDV
process. Transport and vault below are injection points, not deployed endpoints.
"""
from control import Scope, exact, uid, string

def attach_to_agent(transport, vault, paired_site):
    exact(paired_site, ("organizationId","siteId"))
    expected_org,expected_site=uid(paired_site["organizationId"]),uid(paired_site["siteId"])
    if vault.has_identity():
        raise ValueError("module_already_linked")
    # Transport belongs to the already paired Agent host; no second user code.
    receipt=transport.enroll_pdv()
    exact(receipt, ("scope","credential"))
    scope=Scope.parse(receipt["scope"])
    if (scope.organization_id,scope.site_id)!=(expected_org,expected_site):
        raise ValueError("agent_site_mismatch")
    credential=string(receipt["credential"],512)
    if len(credential)<32:
        raise ValueError("invalid_module_credential")
    vault.save_identity(scope,credential)
    return {"state":"waiting_configuration","connectorId":scope.connector_id}
