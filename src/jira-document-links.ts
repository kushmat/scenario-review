import { z } from 'zod';

const object = z.record(z.unknown());

/** Find explicit document references in issue content and remote-link targets. */
export function jiraDocumentLinks(content: unknown[], remote: unknown) {
  const urls = new Set<string>();

  function add(value: unknown) {
    if (typeof value !== 'string') return;
    const url = URL.parse(value);
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) return;
    // Jira site URLs can identify documents under Confluence, or attachments.
    if (url.hostname.endsWith('.atlassian.net') &&
        !/^\/(?:wiki(?:\/|$)|secure\/attachment\/)/i.test(url.pathname)) return;
    if (url.hostname === 'api.atlassian.com' ||
        /\.(?:png|svg|jpe?g|gif|ico|webp)$/i.test(url.pathname)) return;
    urls.add(url.href);
  }

  function readContent(value: unknown) {
    if (typeof value === 'string') {
      for (const match of value.matchAll(/https?:\/\/[^\s<>"`]+/g)) {
        let target = match[0].replace(/[.,;!?]+$/, '');
        const opens = (target.match(/\(/g) ?? []).length;
        let surplus = (target.match(/\)/g) ?? []).length - opens;
        while (surplus > 0 && target.endsWith(')')) {
          target = target.slice(0, -1);
          surplus--;
        }
        add(target);
      }
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(readContent);
      return;
    }
    const node = object.safeParse(value).data;
    if (!node) return;
    const attrs = object.safeParse(node.attrs).data;
    if (node.type === 'link') add(attrs?.href);
    if (node.type === 'inlineCard' || node.type === 'blockCard' || node.type === 'embedCard') add(attrs?.url);
    readContent(node.marks);
    readContent(node.content);
    // Prefer a structured link target to its potentially shortened display text.
    if (!Array.isArray(node.marks) || !node.marks.some(mark => object.safeParse(mark).data?.type === 'link')) {
      readContent(node.text);
    }
  }

  content.forEach(readContent);
  const entries = Array.isArray(remote) ? remote : object.safeParse(remote).data?.remoteLinks;
  const nodes = Array.isArray(entries) ? entries : object.safeParse(entries).data?.nodes;
  if (Array.isArray(nodes)) {
    for (const entry of nodes) {
      const link = object.safeParse(entry).data;
      add(object.safeParse(link?.object).data?.url ?? link?.url);
    }
  }
  return [...urls];
}
