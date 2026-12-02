import 'dotenv/config';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { generate } from './draft.js';
import { ExcludedQaOwnerError, Jira, isExcludedQaOwner, issueKey, qaOwnerField } from './jira.js';

const port = z.coerce.number().int().min(1024).max(65535).parse(process.env.SPRINT_PORT ?? 4173);
const host = `127.0.0.1:${port}`;
const origin = `http://${host}`;
const page = await readFile(new URL('./index.html', import.meta.url), 'utf8');
const assets = new Map([
  ['/', ['text/html', page]],
  ['/app.js', ['text/javascript', await readFile(new URL('./app.js', import.meta.url), 'utf8')]],
  ['/style.css', ['text/css', await readFile(new URL('./style.css', import.meta.url), 'utf8')]],
]);
const drafts = new Map<string, { key: string; jira: Jira; state: 'ready' | 'posting' | 'posted' | 'unknown'; commentId?: string }>();
const sprint = z.object({
  mode: z.enum(['current', 'next']),
  ids: z.array(z.number().int().positive().max(2_147_483_646)).max(2),
});
const post = z.object({ id: z.string().uuid(), confirmed: z.literal(true), comment: z.string().max(30_000).refine(value => Boolean(value.trim())) });

async function body(request: IncomingMessage): Promise<unknown> {
  const chunks = [];
  let size = 0;
  for await (const data of request) {
    const chunk = Buffer.from(data);
    size += chunk.length;
    if (size > 128_000) throw new Error('Request is too large.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function reply(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

const server = createServer(async (request, response) => {
  response.setHeader('cache-control', 'no-store');
  response.setHeader('x-content-type-options', 'nosniff');
  response.setHeader('content-security-policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  if (request.headers.host !== host) return reply(response, 403, { error: 'Open the loopback address printed by the app.' });
  const path = request.url ?? '/';
  const asset = assets.get(path);
  if (request.method === 'GET' && asset) {
    response.writeHead(200, { 'content-type': `${asset[0]}; charset=utf-8` });
    return response.end(asset[1]);
  }
  if (request.method !== 'POST') return reply(response, 404, { error: 'Route not found.' });
  if (request.headers.origin !== origin || request.headers['content-type'] !== 'application/json') {
    return reply(response, 403, { error: 'Requests must come from the local review app.' });
  }
  try {
    const input = await body(request);
    if (path === '/api/tickets') {
      const { mode, ids } = sprint.parse(input);
      if (ids.length && (ids.length !== 2 || ids[0] === ids[1])) {
        return reply(response, 400, { error: 'Provide two distinct upcoming sprint IDs.' });
      }
      return reply(response, 200, await new Jira().sprint(mode, ids));
    }
    if (path === '/api/generate') {
      const { key } = z.object({ key: issueKey }).parse(input);
      const jira = new Jira();
      const eligible = await jira.search(`key = ${key} AND "Platform/s[Select List (multiple choices)]" in (Backend, Decisions) AND type in (Story, Task, Bug)`, ['summary', qaOwnerField]);
      const ticket = eligible.find(issue => issue.key === key);
      if (!ticket) return reply(response, 404, { error: `${key} is outside the backend scope or inaccessible.` });
      if (isExcludedQaOwner(ticket.fields)) return reply(response, 409, { error: new ExcludedQaOwnerError(key).message });
      const result = await generate(await jira.context(key));
      const id = result.canPost ? randomUUID() : null;
      if (id) drafts.set(id, { key, jira, state: 'ready' });
      return reply(response, 200, { ...result, id });
    }
    if (path === '/api/post') {
      const { id, comment } = post.parse(input);
      const draft = drafts.get(id);
      if (!draft) return reply(response, 404, { error: 'Draft expired. Generate a new preview.' });
      if (draft.state === 'posted') return reply(response, 200, { commentId: draft.commentId });
      if (draft.state !== 'ready') return reply(response, 409, { error: 'Posting is in progress or Jira did not confirm the result. Check the issue before retrying.' });
      draft.state = 'posting';
      try {
        draft.commentId = await draft.jira.post(draft.key, comment);
        draft.state = 'posted';
        return reply(response, 200, { commentId: draft.commentId });
      } catch (error) {
        if (error instanceof ExcludedQaOwnerError) {
          draft.state = 'ready';
          return reply(response, 409, { error: error.message });
        }
        draft.state = 'unknown';
        return reply(response, 502, { error: 'Jira did not confirm the comment. Check the issue before generating and posting another draft.' });
      }
    }
    return reply(response, 404, { error: 'Route not found.' });
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError) {
      return reply(response, 422, { error: 'The request or upstream response did not match the expected format.' });
    }
    return reply(response, 502, { error: error instanceof Error ? error.message : 'Operation failed.' });
  }
});
server.listen(port, '127.0.0.1', () => console.log(`Sprint Scenario Review is available at ${origin}`));
