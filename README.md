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

**Add a personal API token as fallback.** Add these values to the ignored
`.env` and restart the app.

```dotenv
SPRINT_JIRA_EMAIL=you@example.com
SPRINT_JIRA_API_TOKEN=<scoped Atlassian Cloud API token>
```

Use the email that owns the token. Your Atlassian admin must enable MCP
API-token authentication. Select `search:jira:agent-interface` to load sprint
tickets, `read:jira:agent-interface` to read issues, and
`write:jira:agent-interface` if you need to post comments. Add
`read:confluence:agent-interface` if you need linked Confluence pages.

When a VS Code connection or an explicit Authorization header is configured,
the app checks that connection first. If it cannot connect or list the Jira
search tool, it selects the personal token using the Atlassian v2 endpoint.
With only the email and token configured, it uses the token directly. The
app keeps the connection selected during generation for the approved comment.

**Configure a credential directly.** Set one of the following in the ignored
`.env` file or supply it through your environment. A direct header takes
precedence over VS Code settings and uses the v2 endpoint by default.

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

**Use a Jira Cloud REST API token.** Put the following in the ignored `.env`.

```dotenv
SPRINT_JIRA_EMAIL=you@example.com
SPRINT_JIRA_REST_API_TOKEN=<your Jira Cloud API token>
```

If you previously entered your REST token under `SPRINT_JIRA_API_TOKEN`,
rename that key to `SPRINT_JIRA_REST_API_TOKEN`. For a scoped REST token, set
`SPRINT_JIRA_REST_CLOUD_ID` to the site UUID shown in `.env.example` for
higidev. The unscoped-token default uses the higidev site URL.

A configured MCP connection gets a read-only search probe first. If the
probe fails, the app uses REST for Jira search, issue context and approved
comments. With only REST credentials configured, it goes directly to REST.
The approved comment uses the same connection as generation, and the
Markdown headings, lists, code blocks, bold text, and links are converted to Jira rich text. With REST, linked Confluence
pages are flagged for manual review. With a working Jira MCP connection,
the REST token is optional.

## Generate and approve scenarios

1. Sign in to the Codex CLI with your ChatGPT account. Generation uses
   `codex exec` by default. On macOS the app can use the CLI bundled with
   ChatGPT, or you can set `SPRINT_CODEX_BIN` to a different executable.
   No separate model endpoint or API key is needed for Codex. To use an
   approved chat-completions endpoint instead, set both
   `SPRINT_MODEL_CHAT_URL` and `SPRINT_MODEL` and set
   `SPRINT_MODEL_API_KEY` if required. Either path sends relevant Jira
   context and selected test excerpts to the selected provider.
2. Choose a sprint and select **Load tickets**. Upcoming search matches the next
   numbered sprint on each active KUI and Mobile board using actual Jira sprint
   IDs. When Jira cannot resolve them from visible DAM and ACT tickets, enter
   both IDs. The upcoming query includes only Backend. Current search preserves
   the QA picker filter and includes Backend and Decisions. KUI-only and
   frontend-only behavior is outside scenario scope. Tickets with Daniel, Tyler,
   Samuel, Sam, or Oladapo in **QA Needed By** are excluded. The app rechecks
   that field before posting.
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

## Run from Azure DevOps

Register a manual YAML pipeline in the QA project using this repository's
`azure-pipelines.yml`. Authorize a GitHub service connection named
`github.com_higish` to read `higish/higi-api-automation`. The job checks
out its `develop` branch to scan existing tests.

Create and authorize the Azure variable group **Scenario Review**. Set
`jiraEmail` and secret `jiraRestApiToken` for a Jira account with read access
to the selected boards and permission to add comments when publishing.
For generation, set `scenarioModelChatUrl` to the approved chat completions URL,
`scenarioModel` to the model or deployment name, and secret
`scenarioModelApiKey` to the provider credential. The hosted agent uses this
model endpoint and its own Jira credentials.

- Choose **Mobile**, **KUI**, **Mobile and KUI**, or **Other board**. Enter the
  Jira board ID for **Other board**.
- Leave **Sprint** at `0` to select the first future sprint in each board's
  Jira backlog order. To override it, select one board and enter the Jira
  sprint ID or the number at the end of its sprint name, such as `283`.
  A matching Jira ID takes precedence over a matching name suffix.
- **List tickets** checks the board and sprint selection without calling the
  model. **Generate drafts** checks generation without posting. **Post comments**
  writes formatted comments to the eligible Jira tickets.

The batch uses the app's Backend Story, Task and Bug scope for DAM and ACT and
applies the QA-owner exclusions. It skips tickets with an existing batch
comment for the same sprint. The `sprint-scenario-review` artifact contains
ticket statuses and returned Jira comment IDs. Review Jira before retrying a
write that reports an unconfirmed result.

To verify board discovery locally, set `SPRINT_BATCH_LIST_ONLY=true` and run
`pnpm sprint:batch`. Set `SPRINT_BATCH_BOARDS` to a comma-separated list of
Jira board IDs and `SPRINT_BATCH_SPRINT` to the optional sprint override.

### Compare model drafts

Add `scenarioReviewModels` to the **Scenario Review** Azure variable group.
Set it to a comma-separated list of 2–8 distinct GPT model or deployment names
served by the approved `scenarioModelChatUrl` with `scenarioModelApiKey`.
The model names must be available to the configured endpoint.

Run the pipeline with **Compare models**. Open the **sprint-scenario-review**
artifact and download `model-review.html`. Each model receives the same Jira
and repository context in an independent request. The report lists each
model's full draft and counts equivalent suggestions by ticket. A separate
model request receives only anonymous scenario titles and groups tests with
the same action, condition, and expected result. Expand a group to inspect
its original titles and their authors. Each model counts once per group.
If equivalence review fails, the report shows normalized title matches.
Successful drafts remain in the report if some models fail. Azure marks that
run failed and still publishes the partial artifact. Compare models makes no
Jira writes.

For a local comparison using your signed-in Codex CLI, leave
`SPRINT_MODEL_CHAT_URL` unset and set `SPRINT_MODEL_REVIEW_MODELS` to the Codex
model IDs. Each model gets a separate ephemeral Codex session.

```sh
SPRINT_BATCH_BOARDS=78 SPRINT_BATCH_COMPARE=true \
SPRINT_MODEL_REVIEW_MODELS=gpt-6.2-sol,gpt-6.2-astra,gpt-6.1-terra,gpt-6-luna \
pnpm sprint:batch
```

Open `.scenario-review/model-review.html` when the local run finishes.

### Compare models with Codex from a self-hosted Azure agent

Use an organization-approved dedicated macOS or Linux agent. In Azure
DevOps create the **Scenario Review Codex** self-hosted pool, authorize
only pipeline 311, and add agent capability `ScenarioReviewCodex=true`.
Install Codex CLI and sign in under the same OS account that runs the
agent. Make the CLI available to the agent process on `PATH`, or set
`SPRINT_CODEX_BIN` in its environment. Check that this account can invoke
all four model IDs and that its use for Jira and repository data is approved.
Use a trusted pipeline branch and keep agent and pool administration restricted.

Select **Compare models with Codex**, **Mobile**, and sprint `0` to review the
upcoming Mobile sprint. This mode uses the agent's Codex login and the four
model IDs shown in the local example. It uses the existing QA Jira variables
and publishes `model-review.html` in the same pipeline artifact.
