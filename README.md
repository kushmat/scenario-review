# Scenario Review

Local browser app for drafting API and ETL scenario titles and posting reviewed
comments to Jira through Atlassian MCP.

## Run locally

Use Node 22 or newer and pnpm 10.33.0. Keep the `higi-api-automation` checkout beside this
repository, or set `SCENARIO_TEST_REPO` to its path. The app reads the working
checkout, including uncommitted test changes.

```bash
pnpm install --frozen-lockfile
cp -n .env.example .env
pnpm start
```

Open [http://127.0.0.1:4173](http://127.0.0.1:4173).

## Jira connection

**Reuse a VS Code MCP entry.** In `.env`, set the exact server name from your
VS Code `mcp.json` and leave the Jira authorization and URL overrides unset.

```dotenv
SPRINT_VSCODE_MCP_SERVER=com.atlassian/atlassian-mcp-server
```

On macOS, the app defaults to `~/Library/Application Support/Code/User/mcp.json`.
Set `SPRINT_VSCODE_MCP_CONFIG` to an absolute path for a different profile or
a workspace `.vscode/mcp.json`. The app reads the selected Atlassian HTTP
entry and uses its URL and explicit `Authorization` header. A full-value
`${env:VARIABLE_NAME}` reference also works if that variable is available to
the app. VS Code browser OAuth sessions, SecretStorage and input prompts
are editor-managed. This app needs a credential of its own for those setups.
For new connections, use [Atlassian MCP v2](https://support.atlassian.com/atlassian-ai-gateway/docs/how-to-upgrade-from-atlassian-mcp-v1-to-atlassian-mcp-v2/).

**Configure a credential directly.** Set one of the following in the ignored
`.env` file or supply it through your environment. Direct credentials take
precedence over VS Code settings and use the v2 endpoint by default.

- If your Atlassian admin enabled MCP API-token auth, create a scoped personal
  token and set `SPRINT_JIRA_AUTHORIZATION="Basic <base64(email:api_token)>"`.
  Base64-encode the exact email and token separated by a colon. Ensure your
  account and token can read Jira issues and, if posting is needed, add Jira
  comments. Confluence links also require Confluence read access.
- For an admin-provided service account key or MCP access token, set
  `SPRINT_JIRA_AUTHORIZATION="Bearer <key-or-access-token>"`.

[Atlassian API-token setup](https://support.atlassian.com/atlassian-ai-gateway/docs/configure-authentication-via-api-token/)
and [service account setup](https://support.atlassian.com/atlassian-ai-gateway/docs/authenticate-with-a-service-account/).
Jira evaluates `currentUser()` and attributes comments to the authenticated
MCP identity.

## Generate and approve scenarios

1. Configure `SPRINT_MODEL_CHAT_URL` with the full URL of an approved
   OpenAI-compatible chat completions endpoint supporting JSON mode. Set
   `SPRINT_MODEL` and `SPRINT_MODEL_API_KEY` as needed. Draft generation sends
   relevant Jira context and selected test excerpts to this endpoint.
2. Choose a sprint and select **Load tickets**. Upcoming search matches the next
   numbered sprint on each active KUI and Mobile board using actual Jira sprint
   IDs. When Jira cannot resolve them from visible DAM and ACT tickets, enter
   both IDs. The upcoming query includes only Backend. Current search preserves
   the QA picker filter and includes Backend and Decisions. KUI-only and
   frontend-only behavior is outside scenario scope.
3. Select a ticket and choose **Generate scenarios**. The app reads its
   description, acceptance criteria, comments, parent or epic, linked issues,
   and supported Confluence page links. It scans `src/features` for related
   API and ETL coverage and includes probable matches and reusable step
   patterns. Review the sources, contract gaps, and any reported inaccessible
   material before approving a draft.
4. Edit the Markdown preview if needed, check the approval box, and select
   **Post to Jira**. Each approval is bound to one ticket and posts through
   Jira MCP. The app shows the comment link after Jira acknowledges the write.

Drafts are held in memory until server restart. Automated generation is a
documentation review. Confirm live behavior separately where the contract is
unclear or conflicting. Jira MCP provides the comments returned in issue
details. The draft flags truncated comments, inaccessible linked issues,
and unsupported document links for manual review.
