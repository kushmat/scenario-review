import { z } from 'zod';
import { jiraApiTokenConnection, jiraConnection } from './jira-config.js';
import { JiraRest } from './jira-rest.js';
import { jiraDocumentLinks } from './jira-document-links.js';

const key = z.string().regex(/^[A-Z][A-Z0-9]*-[1-9]\d*$/);
const issueSchema = z.object({ key, fields: z.record(z.unknown()), names: z.record(z.string()).optional() });
const record = z.record(z.unknown());
const list = z.array(z.unknown());
const text = z.string();

const projects = 'project in (DAM, ACT) AND type in (Story, Task, Bug)';
const platform = '"Platform/s[Select List (multiple choices)]"';
const qa = '"QA Needed By[User Picker (single user)]"';
export const currentQuery = `${projects} AND Sprint in (openSprints()) AND ${qa} in (currentUser(), 61f04956571f760071604736, 620fb999156f53006b26e603, 5bca3340a86b3349680e2274, EMPTY, 64024a9d2847866310ff3791) AND ${platform} in (Backend, Decisions, "KUI 8")`;
export const backend = `${projects} AND ${platform} = Backend`;
export const issueKey = key.regex(/^(DAM|ACT)-[1-9]\d*$/);

export const qaOwnerField = 'customfield_12773';
const excludedQaNames = new Set(['daniel', 'tyler', 'samuel', 'sam', 'oladapo']);

export function isExcludedQaOwner(fields: Record<string, unknown>) {
  const owner = record.safeParse(fields[qaOwnerField]).data;
  if (typeof owner?.displayName !== 'string') return false;
  const name = owner.displayName.split(',').at(-1)?.trim().toLowerCase();
  const first = name?.match(/^[a-z]+/)?.[0];
  return first !== undefined && excludedQaNames.has(first);
}

export class ExcludedQaOwnerError extends Error {
  constructor(id: string) {
    super(`${id} is assigned to an excluded QA owner.`);
  }
}

export class Jira {
  private session: string | null = null;
  private version = '2025-06-18';
  private sequence = 0;
  private ready?: Promise<void>;
  private connection!: Awaited<ReturnType<typeof jiraConnection>>;
  private rest?: JiraRest;
  private cloudId = process.env.SPRINT_JIRA_CLOUD_ID ?? 'https://higidev.atlassian.net';

  constructor(rest?: JiraRest) {
    if (rest) this.rest = rest;
  }

  private async request(method: string, params?: unknown) {
    const { url, authorization } = this.connection;
    const notification = method.startsWith('notifications/');
    const id = ++this.sequence;
    const headers = new Headers({
      authorization, 'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': this.version,
    });
    if (this.session) headers.set('mcp-session-id', this.session);
    const response = await fetch(url, {
      method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(45_000),
      body: JSON.stringify({ jsonrpc: '2.0', method, params, ...(notification ? {} : { id }) }),
    });
    if (!response.ok) throw new Error(`Jira MCP ${method} returned HTTP ${response.status}.`);
    if (method === 'initialize') this.session = response.headers.get('mcp-session-id');
    if (notification) {
      await response.body?.cancel();
      return {};
    }
    let message: unknown;
    if (response.headers.get('content-type')?.includes('text/event-stream')) {
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      try {
        while (message === undefined) {
          const chunk = await reader.read();
          if (chunk.done) break;
          buffer += chunk.value;
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() ?? '';
          for (const frame of frames) {
            const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:'))
              .map(line => line.slice(5).trimStart()).join('\n');
            if (!data) continue;
            const event = record.parse(JSON.parse(data));
            if (event.id === id) { message = event; break; }
          }
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
    } else {
      message = await response.json();
    }
    const envelope = record.parse(message);
    if (envelope.id !== id || envelope.error || !('result' in envelope)) {
      throw new Error(`Jira MCP failed to complete ${method}.`);
    }
    return record.parse(envelope.result);
  }

  private async initialize() {
    if (this.rest) return;
    const rest = JiraRest.fromEnvironment();
    if (!rest) return this.initializeMcp();
    // Only try an MCP identity explicitly configured for this app.
    if (process.env.SPRINT_VSCODE_MCP_SERVER || process.env.SPRINT_JIRA_AUTHORIZATION ||
        process.env.SPRINT_JIRA_API_TOKEN) {
      try {
        await this.initializeMcp();
        await this.invoke('searchJiraIssuesUsingJql', {
          jql: projects, fields: ['summary'], maxResults: 1,
        });
        return;
      } catch {
        // The probe only reads Jira. Never switch transports after a comment attempt.
      }
    }
    this.rest = rest;
  }

  private async initializeMcp() {
    const fallback = jiraApiTokenConnection();
    const primaryConfigured = process.env.SPRINT_VSCODE_MCP_SERVER || process.env.SPRINT_JIRA_AUTHORIZATION;
    if (!fallback) {
      this.connection = await jiraConnection();
      await this.connect();
      return;
    }
    if (primaryConfigured) {
      try {
        this.connection = await jiraConnection();
        await this.connect();
        await this.verifyJiraSearch();
        return;
      } catch {
        // Select the fallback during discovery, before dispatching any Jira operation.
        this.session = null;
        this.version = '2025-06-18';
      }
    }
    this.connection = fallback;
    await this.connect();
    await this.verifyJiraSearch();
  }

  private async verifyJiraSearch() {
    let cursor: string | undefined;
    const seen = new Set<string>();
    do {
      const page = z.object({
        tools: z.array(z.object({ name: text })),
        nextCursor: text.optional(),
      }).parse(await this.request('tools/list', cursor ? { cursor } : {}));
      if (page.tools.some(tool => tool.name === 'searchJiraIssuesUsingJql')) return;
      cursor = page.nextCursor;
      if (cursor && seen.has(cursor)) break;
      if (cursor) seen.add(cursor);
    } while (cursor);
    throw new Error('This Atlassian connection does not expose Jira search. Check the search:jira:agent-interface scope and MCP tool permissions.');
  }

  private get usesMcpV2() {
    return new URL(this.connection.url).pathname.startsWith('/v2/mcp');
  }

  private async connect() {
    const result = await this.request('initialize', {
      protocolVersion: this.version, capabilities: {},
      clientInfo: { name: 'higi-sprint-scenarios', version: '1.0.0' },
    });
    this.version = text.parse(result.protocolVersion);
    await this.request('notifications/initialized');
  }

  private async invoke(name: string, args: Record<string, unknown>): Promise<unknown> {
    const result = await this.request('tools/call', {
      name, arguments: { cloudId: this.cloudId, ...args },
    });
    const content = z.array(z.object({ type: text, text: text.optional() })).parse(result.content ?? []);
    const raw = content.find(item => item.type === 'text')?.text;
    if (result.isError) {
      if (/permission to connect via API token/i.test(raw ?? '')) {
        throw new Error('Atlassian denied MCP access via API token for this Jira site. Ask your Atlassian organization admin to enable MCP API-token authentication, or use an authorized MCP OAuth access token.');
      }
      if (/tool .* not found|unknown tool/i.test(raw ?? '')) {
        throw new Error(`This Atlassian connection does not expose ${name}. Use an MCP credential with Jira tool access.`);
      }
      throw new Error(`Jira MCP could not complete ${name}. Check site access and tool permissions.`);
    }
    if (raw) {
      try { return JSON.parse(raw); } catch { return result.structuredContent ?? raw; }
    }
    if (result.structuredContent !== undefined) return result.structuredContent;
    throw new Error(`Jira MCP returned no content for ${name}.`);
  }

  async search(jql: string, fields: string[]) {
    this.ready ??= this.initialize();
    await this.ready;
    const issues: z.infer<typeof issueSchema>[] = [];
    const seen = new Set<string>();
    let nextPageToken: string | undefined;
    do {
      const result = this.rest
        ? await this.rest.search(jql, fields, nextPageToken)
        : await this.invoke('searchJiraIssuesUsingJql', { jql, fields, maxResults: 50, nextPageToken });
      const legacy = z.object({
        issues: z.array(issueSchema), nextPageToken: text.nullish(), isLast: z.boolean().optional(),
      }).safeParse(result);
      const page = legacy.success ? legacy.data : z.object({
        issues: z.object({
          nodes: z.array(issueSchema),
          pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: text.nullish() }),
        }),
      }).transform(({ issues }) => ({
        issues: issues.nodes, nextPageToken: issues.pageInfo.endCursor, isLast: !issues.pageInfo.hasNextPage,
      })).parse(result);
      issues.push(...page.issues);
      nextPageToken = page.nextPageToken || undefined;
      if (!nextPageToken && page.isLast === false) throw new Error('Jira returned an incomplete search page.');
      if (nextPageToken && seen.has(nextPageToken)) throw new Error('Jira repeated a search page.');
      if (nextPageToken) seen.add(nextPageToken);
    } while (nextPageToken);
    return [...new Map(issues.map(issue => [issue.key, issue])).values()];
  }

  async sprint(mode: 'current' | 'next', override: number[]) {
    let jql = `${currentQuery} AND ${platform} in (Backend, Decisions)`;
    let sprintIds = override;
    if (mode === 'next') {
      if (!sprintIds.length) {
        const field = process.env.SPRINT_JIRA_SPRINT_FIELD ?? 'customfield_10200';
        const [activeIssues, futureIssues] = await Promise.all([
          this.search(`${projects} AND Sprint in (openSprints())`, [field]),
          this.search(`${projects} AND Sprint in (futureSprints())`, [field]),
        ]);
        const names = (process.env.SPRINT_BOARD_NAMES ?? 'KUI,Mobile').split(',').map(name => name.trim().toLowerCase());
        const sprint = z.object({
          name: text, state: text, id: z.number().int().positive(), boardId: z.number().int().positive(),
        });
        const collect = (issues: z.infer<typeof issueSchema>[], state: string) => {
          const discovered = issues.flatMap(issue => list.safeParse(issue.fields[field]).data ?? [])
            .flatMap(value => sprint.safeParse(value).data ?? []).filter(value => value.state.toLowerCase() === state);
          return [...new Map(discovered.map(value => [value.id, value])).values()];
        };
        const active = collect(activeIssues, 'active');
        const future = collect(futureIssues, 'future');
        sprintIds = names.map(name => {
          const matches = active.filter(value => value.name.toLowerCase().split(/[^a-z0-9]+/).includes(name));
          const [current] = matches;
          if (matches.length !== 1 || !current) {
            throw new Error(`Could not identify one active ${name} sprint. Enter the two upcoming sprint IDs.`);
          }
          const nextName = current.name.replace(/(\d+)$/, (_, number: string) => String(Number(number) + 1));
          const next = future.filter(value => value.boardId === current.boardId && value.name === nextName);
          if (next.length !== 1 || !next[0]) {
            throw new Error(`Could not confirm the upcoming sprint for ${current.name}. Enter the two upcoming sprint IDs.`);
          }
          return next[0].id;
        });
        if (sprintIds.length !== 2 || new Set(sprintIds).size !== 2) throw new Error('Enter the two upcoming sprint IDs.');
      }
      jql = `${backend} AND Sprint in (${sprintIds.join(', ')}) AND Sprint in (futureSprints())`;
    }
    const issues = await this.search(`${jql} ORDER BY key ASC`, ['summary', qaOwnerField]);
    const tickets = issues.filter(issue => !isExcludedQaOwner(issue.fields))
      .map(issue => ({ key: issue.key, title: text.parse(issue.fields.summary) }));
    return { jql, sprintIds, tickets };
  }

  async issue(issueIdOrKey: string) {
    this.ready ??= this.initialize();
    await this.ready;
    const result = this.rest ? await this.rest.issue(issueIdOrKey) : await this.invoke('getJiraIssue', {
      issueIdOrKey, fields: ['*all'], expand: 'names', responseContentFormat: 'markdown', updateHistory: false,
    });
    const direct = issueSchema.safeParse(result);
    if (direct.success) return direct.data;
    return z.object({ issues: z.object({ nodes: z.array(issueSchema).length(1) }) })
      .parse(result).issues.nodes[0]!;
  }

  async context(id: string) {
    const issue = await this.issue(id);
    const warnings: string[] = [];
    const related = new Set<string>();
    const { fields } = issue;
    const addKey = (value: unknown) => {
      const candidate = key.safeParse(value);
      if (candidate.success && candidate.data !== id) related.add(candidate.data);
    };
    const parent = record.safeParse(fields.parent).data;
    addKey(parent?.key);
    for (const [field, name] of Object.entries(issue.names ?? {})) {
      if (/^epic link$/i.test(name)) addKey(fields[field]);
    }
    addKey(fields.customfield_10600);
    for (const link of list.safeParse(fields.issuelinks).data ?? []) {
      const entry = record.safeParse(link).data;
      for (const direction of ['inwardIssue', 'outwardIssue']) {
        addKey(record.safeParse(entry?.[direction]).data?.key);
      }
    }
    const compact = ({ key: id, fields, names }: typeof issue) => {
      const comments = record.safeParse(fields.comment).data;
      const entries = list.safeParse(comments?.comments).data ?? [];
      if (typeof comments?.total === 'number' && comments.total > entries.length) {
        warnings.push(`${id} exposes only ${entries.length} of ${comments.total} comments through issue details. Review the remaining Jira comments.`);
      }
      return {
        key: id, summary: fields.summary, description: fields.description,
        acceptanceCriteria: Object.fromEntries(Object.entries(fields).filter(([name, value]) =>
          value != null && (/acceptance.?criteria/i.test(names?.[name] ?? name) || name === 'customfield_11600' ||
            (process.env.SPRINT_JIRA_AC_FIELDS ?? '').split(',').map(field => field.trim()).includes(name)))),
        comments: entries.map(value => {
          const comment = record.safeParse(value).data;
          return { body: comment?.body, created: comment?.created };
        }),
        issueLinks: fields.issuelinks,
      };
    };
    const primary = compact(issue);
    for (const id of JSON.stringify(primary).match(/\b(?:DAM|ACT|TES)-[1-9]\d*\b/g) ?? []) addKey(id);
    const linked = [...related];
    const loaded = [];
    // Keep requests bounded while preserving parent and direct Jira links first.
    for (const relatedId of linked.slice(0, 12)) {
      try { loaded.push(compact(await this.issue(relatedId))); }
      catch { warnings.push(`Review ${relatedId} in Jira. Its context could not be loaded.`); }
    }
    if (linked.length > 12) warnings.push(`Additional linked issues to review: ${linked.slice(12).join(', ')}.`);
    let remote: unknown = [];
    try {
      remote = this.rest ? await this.rest.links(id)
        : await this.invoke('getJiraIssueRemoteIssueLinks', { issueIdOrKey: id });
    }
    catch { warnings.push('Jira remote links could not be loaded. Review linked documents in Jira.'); }
    const urls = jiraDocumentLinks([primary, ...loaded].flatMap(source => [
      source.description,
      ...Object.values(source.acceptanceCriteria),
      ...source.comments.map(comment => comment.body),
    ]), remote);
    const documents = [];
    for (const url of urls) {
      const pageId = url.match(/^https:\/\/higidev\.atlassian\.net\/wiki\/.*\/pages\/(\d+)/)?.[1];
      if (this.rest || !pageId || documents.length >= 8) {
        warnings.push(`Review linked document: ${url}`);
        continue;
      }
      try { documents.push({ url, page: await this.invoke('getConfluencePage', { pageId, contentFormat: 'markdown' }) }); }
      catch { warnings.push(`Linked document could not be loaded: ${url}`); }
    }
    return { primary, related: loaded, documents, warnings };
  }

  async post(id: string, commentBody: string) {
    this.ready ??= this.initialize();
    await this.ready;
    if (isExcludedQaOwner((await this.issue(id)).fields)) throw new ExcludedQaOwnerError(id);
    const result = this.rest ? await this.rest.post(id, commentBody) : await this.invoke(this.usesMcpV2 ? 'addOrEditJiraIssueComment' : 'addCommentToJiraIssue', {
      issueIdOrKey: id, commentBody, contentFormat: 'markdown',
    });
    const parsed = record.safeParse(result).data;
    const nodes = list.safeParse(record.safeParse(parsed?.comments).data?.nodes).data;
    const commentId = parsed?.commentId ?? parsed?.id ?? record.safeParse(parsed?.comment).data?.id ?? record.safeParse(nodes?.[0]).data?.id;
    if ((typeof commentId !== 'number' && typeof commentId !== 'string') || !/^\d+$/.test(String(commentId))) {
      throw new Error('Jira did not return a comment ID. Check the issue before posting again.');
    }
    return String(commentId);
  }
}
