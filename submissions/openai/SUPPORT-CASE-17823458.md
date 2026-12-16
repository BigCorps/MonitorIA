# OpenAI support case #17823458 — technical report (English, ready to send)

Send only with the owner’s authorization. Do not attach credentials, tokens or customer data.

---

Subject: Case #17823458 — MonitorIA (plugin_asdk_app_6a7212127dd881919903838689b8156b): approved 1.0.2 cannot be published; corrected package blocked as MCP replacement

Hello,

Plugin: **MonitorIA** · Developer: **BigCorps Tecnologia** · Plugin ID: `plugin_asdk_app_6a7212127dd881919903838689b8156b` · Package name: `app-6a7212127dd881919903838689b8156b` · Approved version: **1.0.2** · Category: Business & Operations.

**What happens**

1. Publishing the approved 1.0.2 fails with: *“Publish Version failed: This package omits the plugin's existing MCP. Restore its MCP declaration and connection before submitting or publishing. Removing the MCP isn't supported.”*
2. The approved 1.0.2 release ZIP contains only `.codex-plugin/plugin.json` and `assets/monitoria-icon.svg`; it was created by the migration from the previous submission form and has no `.mcp.json`/`mcpServers`.
3. Uploading a corrected package that declares the same server is rejected with: *“Keep the existing MCP connection. Configure the existing MCP app before updating its plugin ZIP.”* The dashboard offers no control to configure that existing MCP app.

Your team confirmed this is a known issue with configuring and resubmitting migrated plugins.

**What we prepared (not uploaded)**

Version 1.0.3 in the Codex compatibility format, same `name`, same icon, no `.app.json`, hooks, skills, headers or secrets:

```json
{
  "mcpServers": {
    "monitoria": {
      "url": "https://monitoria.cam/mcp",
      "extensions": { "com.openai": { "auth": {
        "type": "oauth",
        "authorizationUrl": "https://xwejfayeackbrilipgrj.supabase.co/auth/v1/oauth/authorize",
        "tokenUrl": "https://xwejfayeackbrilipgrj.supabase.co/auth/v1/oauth/token",
        "registrationUrl": "https://xwejfayeackbrilipgrj.supabase.co/auth/v1/oauth/clients/register",
        "resource": "https://monitoria.cam/mcp",
        "client": { "mode": "dcr" }
      } } }
    }
  }
}
```

Server facts (verified 16 Dec 2026): Streamable HTTP; `initialize` and `tools/list` public; 17 tools, all `readOnlyHint: true`, `destructiveHint: false`, `openWorldHint: false`, `securitySchemes: [oauth2]`; any `tools/call` without a valid token returns 401 with `WWW-Authenticate: Bearer resource_metadata="https://monitoria.cam/.well-known/oauth-protected-resource/mcp"`; authorization server advertises PKCE S256, DCR and refresh tokens; domain challenge served at `/.well-known/openai-apps-challenge`. The MCP origin is unchanged since approval.

**What we need**

1. Restore (or let us configure) the association between the existing MCP app (`asdk_app_6a7212127dd881919903838689b8156b`) and the plugin, so an update that declares the same URL is treated as keeping the connection, not replacing it.
2. Confirm the expected server key and whether `auth.type` should be `oauth` (our server has no anonymous tools) or must match a value stored during migration.
3. Confirm that publishing the restored package will not unlist or reset the approved 1.0.2 listing.

We will not reconnect, relist, delete or re-upload until you confirm.

Thank you,
BigCorps Tecnologia — MonitorIA.cam
