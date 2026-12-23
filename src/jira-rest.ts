import { jiraCommentDocument } from './jira-comment-format.js';

const defaultSite = 'https://higidev.atlassian.net';

export class JiraRest {
  private constructor(private base: string, private authorization: string) {}

  static fromEnvironment() {
    const token = process.env.SPRINT_JIRA_REST_API_TOKEN?.trim();
    if (!token) return undefined;
    const email = process.env.SPRINT_JIRA_EMAIL?.trim();
    if (!email || /[:\s]/.test(email) || /\s/.test(token)) {
      throw new Error('Set SPRINT_JIRA_EMAIL to the account that owns the Jira REST API token.');
    }
    const site = URL.parse(process.env.SPRINT_JIRA_REST_SITE ?? defaultSite);
    if (!site || !/^https:\/\/[a-z0-9-]+\.atlassian\.net\/$/i.test(site.href)) {
      throw new Error('Set SPRINT_JIRA_REST_SITE to an Atlassian Cloud site URL.');
    }
    const cloudId = process.env.SPRINT_JIRA_REST_CLOUD_ID?.trim();
    if (cloudId && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(cloudId)) {
      throw new Error('SPRINT_JIRA_REST_CLOUD_ID must be a Jira Cloud site UUID.');
    }
    const base = cloudId ? `https://api.atlassian.com/ex/jira/${cloudId}` : site.origin;
    return new JiraRest(base, `Basic ${Buffer.from(`${email}:${token}`, 'utf8').toString('base64')}`);
  }

  private async request(path: string, body?: unknown): Promise<unknown> {
    const response = await fetch(`${this.base}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: this.authorization, accept: 'application/json', 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
      signal: AbortSignal.timeout(45_000),
    });
    if (!response.ok) {
      throw new Error(`Jira REST returned HTTP ${response.status} for ${path.split('?')[0]}.`);
    }
    return response.json();
  }

  search(jql: string, fields: string[], nextPageToken?: string) {
    return this.request('/rest/api/3/search/jql', { jql, fields, nextPageToken, maxResults: 50 });
  }

  issue(id: string) {
    return this.request(`/rest/api/3/issue/${encodeURIComponent(id)}?fields=*all&expand=names&updateHistory=false`);
  }

  links(id: string) {
    return this.request(`/rest/api/3/issue/${encodeURIComponent(id)}/remotelink`);
  }

  boardSprints(board: number, startAt: number, futureOnly: boolean) {
    const query = new URLSearchParams({ startAt: String(startAt), maxResults: '50' });
    if (futureOnly) query.set('state', 'future');
    return this.request(`/rest/agile/1.0/board/${board}/sprint?${query}`);
  }

  boardSprintIssues(board: number, sprint: number, jql: string, nextPageToken?: string) {
    const query = new URLSearchParams({ jql, fields: 'summary,customfield_12773', maxResults: '50' });
    if (nextPageToken) query.set('nextPageToken', nextPageToken);
    return this.request(`/rest/software/1.0/board/${board}/sprint/${sprint}/issue?${query}`);
  }

  comments(id: string, startAt: number) {
    return this.request(`/rest/api/3/issue/${encodeURIComponent(id)}/comment?startAt=${startAt}&maxResults=50`);
  }

  post(id: string, comment: string) {
    return this.request(`/rest/api/3/issue/${encodeURIComponent(id)}/comment`, {
      body: jiraCommentDocument(comment),
    });
  }
}
