import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { z } from 'zod';

const defaultUrl = 'https://mcp.atlassian.com/v2/mcp';
const profile = z.object({
  servers: z.record(z.unknown()).optional(),
  mcpServers: z.record(z.unknown()).optional(),
});
const server = z.object({
  type: z.literal('http').optional(),
  url: z.string(),
  headers: z.record(z.string()).optional(),
});

function validAuthorization(value: string | undefined) {
  const authorization = value?.trim();
  if (!authorization || !/^(Bearer|Basic) [^\s]+$/i.test(authorization) || authorization.includes('${')) {
    throw new Error('Set a complete Jira MCP Authorization header using Basic or Bearer authentication.');
  }
  return authorization;
}

export function jiraApiTokenConnection() {
  const email = process.env.SPRINT_JIRA_EMAIL?.trim();
  const token = process.env.SPRINT_JIRA_API_TOKEN?.trim();
  if (!email && !token) return undefined;
  if (!email || !token || /[:\s]/.test(email) || /\s/.test(token)) {
    throw new Error('Set both SPRINT_JIRA_EMAIL and SPRINT_JIRA_API_TOKEN for Jira MCP API-token authentication.');
  }
  return { url: defaultUrl, authorization: `Basic ${Buffer.from(`${email}:${token}`, 'utf8').toString('base64')}` };
}

export async function jiraConnection() {
  const authorization = process.env.SPRINT_JIRA_AUTHORIZATION;
  const explicitUrl = process.env.SPRINT_JIRA_MCP_URL;
  const name = process.env.SPRINT_VSCODE_MCP_SERVER;
  if (authorization || !name) {
    return { url: explicitUrl ?? defaultUrl, authorization: validAuthorization(authorization) };
  }
  if (explicitUrl) throw new Error('Unset SPRINT_JIRA_MCP_URL when using the VS Code entry and its Authorization header.');
  const path = process.env.SPRINT_VSCODE_MCP_CONFIG ??
    join(homedir(), 'Library', 'Application Support', 'Code', 'User', 'mcp.json');
  const contents = await readFile(path, 'utf8').catch(() => {
    throw new Error('Could not read the selected VS Code MCP config. Check SPRINT_VSCODE_MCP_CONFIG.');
  });
  const parsed = ts.parseConfigFileTextToJson(path, contents);
  if (parsed.error) throw new Error('Could not parse the selected VS Code MCP config as JSON with comments.');
  const config = profile.safeParse(parsed.config);
  if (!config.success) throw new Error('The selected VS Code MCP config has an invalid structure.');
  const entry = server.safeParse((config.data.servers ?? config.data.mcpServers ?? {})[name]);
  if (!entry.success) throw new Error('The selected VS Code MCP server must be an HTTP entry with a URL.');
  const url = URL.parse(entry.data.url);
  if (!url || url.origin !== 'https://mcp.atlassian.com' || url.username || url.password || url.search ||
      url.hash || !/^\/v[12]\/mcp(?:\/|$)/.test(url.pathname)) {
    throw new Error('The selected MCP entry must use an official HTTPS Atlassian MCP URL.');
  }
  const value = Object.entries(entry.data.headers ?? {}).find(([header]) => header.toLowerCase() === 'authorization')?.[1];
  if (!value) throw new Error('This VS Code entry has no Authorization header. Use an environment credential for VS Code OAuth or prompted secrets.');
  const variable = value.match(/^\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/)?.[1];
  return { url: url.href, authorization: validAuthorization(variable ? process.env[variable] : value) };
}
