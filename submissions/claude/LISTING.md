# Claude Connectors Directory — MonitorIA listing (English)

Texts for the existing submission at claude.ai/directory/manage (MCP connector “MonitorIA”, BigCorps).
Paste each fenced block into the matching portal field. Limits from the portal: name ≤ 100, one-liner ≤ 200, description ≤ 2,000.
`test/mcp-directory-submissions.test.ts` checks the limits and that every tool named here exists.

> Scope note. These texts describe the server **exactly as it runs today** (17 read-only tools, including probable-person continuity).
> If the owner approves the aggregated data profile (`../shared/BACKEND-CHANGES-REQUIRED.md`, B1), replace the paragraph marked
> **[CURRENT SCOPE]** with the one marked **[AFTER B1]** only after B1 is deployed and verified. Never publish the B1 wording before that.

## 1. Name and subtitle

```text name
MonitorIA
```

Subtitle / one-liner (portal “one-liner”):

```text one-liner
Ask read-only operational questions about your business cameras: openings, closings, service periods, deliveries and camera health. No facial recognition.
```

## 2. Short description

```text short
Read-only operational insights from cameras your organization manages, with per-organization OAuth consent, probabilistic results and no facial recognition.
```

## 3. Full description

```text description
MonitorIA (MonitorIA.cam) lets authorized staff of a business ask Claude operational questions about the cameras their organization already monitors with MonitorIA: when a store opened or closed, whether a gate or door changed state, how many service periods or deliveries were recorded, how two periods compare, and which camera-health alerts (blurred image, camera moved, no recent observation) are open.

All 17 tools are read-only. They cannot delete records, change settings or control cameras. Access requires a MonitorIA.cam account; at sign-in the user chooses which organizations Claude may query, and access can be revoked at any time.

[CURRENT SCOPE] Some answers describe people and vehicles seen on camera as probable, short-term visual matches within the same camera (for example clothing color, probable role such as staff or customer, and service periods). MonitorIA does not perform facial recognition, biometric identification, civil identification, emotion recognition or license-plate reading, and it does not know who anyone is.

Transparency to people on camera: the organization that operates the cameras is the data controller. It must inform employees, customers and visitors that the area is monitored (MonitorIA provides a printable signage template and a staff notice template) and obtain consent where the law requires it. MonitorIA cannot verify that every customer has done so. Covert surveillance, stalking, tracking a specific person, identifying individuals or automated decisions about workers are prohibited by our terms.

Results are probabilistic and can be wrong. A person must review the original recording before any relevant decision. Images are returned only when explicitly requested, via links that expire in about 5 minutes, and may show third parties.
```

Replacement paragraph for **[AFTER B1]** (use only after deployment and verification):

```text after-b1
By default, connections receive only operational and aggregated information (counts, times, states, processes and camera health), without descriptions of individuals or images. An organization administrator can enable detailed event data only after recording that people in the monitored areas have been informed and that consent was obtained where required.
```

## 4. Key capabilities

- Opening and closing times, doors, gates and other configured visual states (`get_visual_state`, `get_routine_summary`, `ask_monitoria`).
- Operational summaries and period comparisons (`get_operational_summary`, `compare_periods`).
- Service, delivery and visit periods (`search_operational_sessions`, `get_session_details`).
- Event timeline search and event details (`search_events`, `get_event_details`).
- Routines, processes and recurring operation patterns (`get_routine_summary`, `get_process_summary`, `get_operation_patterns`).
- Camera health and operational insights (`search_insights`).
- Sites, cameras and capabilities (`list_sites`, `list_cameras`, `get_camera_overview`, `get_monitoria_capabilities`).
- Temporary visual evidence on explicit request (`get_evidence`).

## 5. Target audience

Owners, managers and authorized operations staff of small and medium businesses in Brazil (stores, restaurants, warehouses, condominiums, clinics) that already use MonitorIA.cam with their own cameras and have a legitimate purpose and legal basis for monitoring.

## 6. Example prompts (portal “use cases”; see TEST-CASES.md)

1. “What time did the store open and close yesterday?” → `ask_monitoria`
2. “Summarize today’s operation across my cameras.” → `ask_monitoria`
3. “Compare this week’s service periods with last week.” → `compare_periods`
4. “Is any camera blurred, blocked or moved this week?” → `search_insights`
5. “Was the warehouse gate left open after 10 pm on Friday?” → `get_visual_state`

## 7. Authentication flow

1. The user adds the connector; Claude registers itself through OAuth 2.0 Dynamic Client Registration.
2. Sign-in at monitoria.cam (Supabase Auth, authorization code + PKCE S256).
3. Consent screen: the user selects the organizations Claude may query (only organizations they belong to).
4. Tokens are issued for the resource `https://monitoria.cam/mcp` with a dedicated read-only role; every call rechecks the grant and the membership.
5. Revocation: MonitorIA dashboard → Profile → MCP connections, or disconnect in Claude. Revocation stops further queries immediately.

Portal answers: Authentication requirement → **Required**; method → **OAuth (dynamic client registration)**. Do not enter a client ID/secret in the portal. Data handling → **our own API**; no personal health data; no sponsored content.

## 8. Data accessed

- Account and authorization: user ID, e-mail claim, OAuth client, authorized organizations and role.
- Operational data of authorized organizations: sites, cameras and status, events and descriptions, visual states, service periods, routines, processes, insights and camera-health incidents.
- [CURRENT SCOPE] Probable people/vehicle matches: non-biometric visual descriptors (clothing, hair, accessories), probable role and short-term continuity within a camera; configured staff routine patterns.
- Images, only through `get_evidence` or when evidence is explicitly requested.
- Audit log of each call (tool, status, duration, result count, hash of arguments) retained up to 90 days. Full prompts and responses are not stored by MonitorIA; Claude conversation history is never requested.

## 9. Privacy notices

- Camera footage can show employees, customers and visitors who are not MonitorIA users. The operating organization is responsible for signage, notices and consent where required.
- Data returned by a tool is sent to Anthropic to answer the conversation, under the user’s Claude settings and Anthropic’s policies.
- MonitorIA does not sell personal data. Retention: event metadata up to 365 days; preserved clips 3, 7 or 30 days by plan; signed image links about 5 minutes.

## 10. Limitations and restrictions

- Read-only; no camera control, no deletion, no configuration changes.
- No facial recognition, biometric identification, civil identity, age estimation beyond a broad optional “probable child/adult” label, emotion recognition or plate reading.
- Probable matches are not identities. Absence of events does not prove nothing happened; “online” does not mean “monitoring”.
- Not for covert surveillance, stalking, locating or tracking a specific individual, law-enforcement decisions, or automated disciplinary or employment decisions.
- Coverage depends on camera placement, lighting, resolution, plan and retention.

## 11. Support

- Support page: https://monitoria.cam/integrations/monitoria-mcp/support (must show the official channel before resubmission — FRONTEND F1)
- Contact for review updates: the company e-mail registered in the portal.

## 12. Required URLs

| Field | URL |
|---|---|
| Website | https://monitoria.cam |
| Documentation | https://monitoria.cam/integrations/monitoria-mcp |
| Privacy policy | https://monitoria.cam/integrations/monitoria-mcp/privacy |
| Terms | https://monitoria.cam/integrations/monitoria-mcp/terms |
| Support | https://monitoria.cam/integrations/monitoria-mcp/support |
| Monitoring notice template | https://monitoria.cam/aviso-de-monitoramento |
| MCP server | https://monitoria.cam/mcp |

## 13. Response to the feedback

See `REVIEW-RESPONSE.md` (two versions: §A after B1; §B clarification request usable now).

## 14. Release notes (portal “What changed”)

```text release-notes
Listing updated for transparency: it now states who must inform people on camera (the operating organization), links the monitoring-notice template, lists what MonitorIA does not do (no facial recognition, identification or tracking of specific people) and requires human review of probabilistic results. Server, tools and permissions are unchanged and remain read-only.
```
