# Response to the Anthropic review — MonitorIA

Feedback: *“Watches or records someone else; nothing says they are told.”*

Two versions. Send **only one**, and only with the owner’s authorization:

- **§B — clarification request (usable now):** the listing text is fixed, the substantive question remains open.
- **§A — resubmission response:** use only after the aggregated data profile (B1) is deployed and verified. F1–F3 are already live (16 Dec 2026, `ade25e4`), but B1 is not; until it is, §A would claim controls that do not exist.

Do not state anywhere that Anthropic has approved anything.

---

## §B — Clarification request (current state)

Subject: MonitorIA (BigCorps) — clarification on monitored-person transparency before resubmission

Hello,

Thank you for reviewing MonitorIA. We take the concern about people who appear on camera seriously and want to resubmit only with a scope that fits your policies.

How the connector works today:

- MonitorIA is a remote, read-only MCP server (https://monitoria.cam/mcp, 17 tools) for businesses that already use MonitorIA.cam with their own cameras. Users sign in with OAuth 2.0 (PKCE, dynamic client registration) and choose which of their organizations Claude may query. Access can be revoked at any time.
- Most answers are operational and aggregated: opening and closing times, door and gate states, service and delivery counts, process steps and camera-health alerts.
- Some tools also return probable, short-term visual matches of people within the same camera (non-biometric descriptors such as clothing color, a probable role such as staff or customer, and service periods), and images on explicit request through links that expire after about 5 minutes. There is no facial recognition, biometric template, civil identity, emotion recognition or plate reading.

What we changed in the listing and on our public pages:

- The listing now states that the organization operating the cameras is the data controller and must inform employees, customers and visitors, and obtain consent where the law requires it. It links our printable signage template (https://monitoria.cam/aviso-de-monitoramento).
- It prohibits covert surveillance, stalking, tracking a specific person, identification and automated employment decisions, and requires human review of probabilistic results.
- The public connector page (https://monitoria.cam/integrations/monitoria-mcp) now has a section on people in the images ("Pessoas nas imagens e privacidade") with the same points. It also says that MonitorIA does not automatically verify that notices were posted or delivered, or that each person consented. The connector privacy policy names Claude (Anthropic) as a recipient and lists every category of person-related data that the tools return. The support page lists our official contact channels.

Our own data-protection program: MonitorIA acts as processor for its customers under a data processing agreement (https://monitoria.cam/dpa), with published privacy, retention and subprocessor policies, and Brazilian data protection law (LGPD) controls. There is no facial recognition or biometric template anywhere in the product.

What we cannot claim yet:

- Our terms contractually require customers to post notices, and we provide signage and staff-notice templates. We do not have verified evidence that every customer has done so, and people on camera do not individually consent.

Our question: is it acceptable for a directory connector to return probable short-term person matches from customer-operated cameras when the operator is contractually required to post notices, or should the directory version be limited to aggregated operational information unless an administrator records that people were informed and that consent was obtained where required? We are prepared to implement the second option as an explicit, per-connection data profile on the same server.

Policy and terms: https://monitoria.cam/integrations/monitoria-mcp/privacy · https://monitoria.cam/integrations/monitoria-mcp/terms

Thank you,
Bigcorps Tecnologia LTA — MonitorIA.cam

---

## §A — Resubmission response (only after B1, F1–F3 are live)

Hello,

Thank you for the feedback that MonitorIA “watches or records someone else; nothing says they are told.” We agree that people on camera need to be informed and have changed both the listing and the connector.

How MonitorIA works: it is a read-only MCP server (https://monitoria.cam/mcp) for businesses that use MonitorIA.cam with their own cameras. Users sign in with OAuth 2.0 and choose which organizations Claude may query; access can be revoked at any time. MonitorIA performs no facial recognition, biometric identification, civil identification, emotion recognition or plate reading.

What changed:

1. **Aggregated by default.** New connections receive only operational and aggregated information (counts, opening and closing times, door and gate states, processes, camera health). Descriptions of individuals, probable-person continuity, staff routine patterns and images are not returned.
2. **Detailed data requires a recorded attestation.** An organization administrator can enable detailed event data for a connection only after recording that people in the monitored areas were informed (signage and staff notice) and that consent was obtained where required. The attestation is stored with the connection and can be withdrawn; withdrawing it returns the connection to the aggregated profile.
3. **Public transparency.** The listing, the connector page (https://monitoria.cam/integrations/monitoria-mcp) and the privacy policy now explain who informs people on camera, link our signage template (https://monitoria.cam/aviso-de-monitoramento), name Claude and Anthropic as recipients of tool results, and require human review of probabilistic results.
4. **Prohibited uses** in our terms: covert surveillance, stalking, locating or tracking a specific individual, identification of people, law-enforcement decisions and automated employment decisions.

Remaining limitation we want to be clear about: MonitorIA cannot independently inspect each customer’s premises. The attestation is the administrator’s declaration, backed by our terms, not an audit.

We kindly request a new review of the submission.

Bigcorps Tecnologia LTA — MonitorIA.cam
