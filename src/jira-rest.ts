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
    const response = await fetch(`${this.base}/rest/api/3${path}`, {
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
    return this.request('/search/jql', { jql, fields, nextPageToken, maxResults: 50 });
  }

  issue(id: string) {
    return this.request(`/issue/${encodeURIComponent(id)}?fields=*all&expand=names&updateHistory=false`);
  }

  links(id: string) {
    return this.request(`/issue/${encodeURIComponent(id)}/remotelink`);
  }

  post(id: string, comment: string) {
    // Preserve the approved text and line breaks in Jira's document format.
    const content = comment.split(/\r?\n/).map(line => ({
      type: 'paragraph', content: line ? [{ type: 'text', text: line }] : [],
    }));
    return this.request(`/issue/${encodeURIComponent(id)}/comment`, {
      body: { type: 'doc', version: 1, content },
    });
  }
}
