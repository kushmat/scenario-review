import 'dotenv/config';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { generate, generateDraft, generateWithEndpoint, prepareDraft } from './draft.js';
import { generateWithCodex } from './codex-generation.js';
import { groupEquivalentScenarios, modelReport, type TicketReview } from './model-report.js';
import { Jira, backend, isExcludedQaOwner, issueKey } from './jira.js';
import { JiraRest } from './jira-rest.js';

const positive = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const sprintSchema = z.object({ id: positive, name: z.string(), state: z.string() });
const sprintPage = z.object({ isLast: z.boolean(), values: z.array(sprintSchema) });
const issuePage = z.object({
  issues: z.array(z.object({ key: z.string(), fields: z.record(z.unknown()) })),
  nextPageToken: z.string().nullish(), isLast: z.boolean().optional(),
});

async function findSprint(rest: JiraRest, board: number, selector: number) {
  const candidates: z.infer<typeof sprintSchema>[] = [];
  let startAt = 0;
  while (true) {
    const page = sprintPage.parse(await rest.boardSprints(board, startAt, selector === 0));
    if (selector === 0) {
      const next = page.values.find(sprint => sprint.state === 'future');
      if (next) return next;
    } else {
      const exact = page.values.find(sprint => sprint.id === selector);
      if (exact) return exact;
      candidates.push(...page.values.filter(sprint => Number(sprint.name.match(/\b(\d+)\s*$/)?.[1]) === selector));
    }
    if (page.isLast) break;
    if (!page.values.length) throw new Error(`Jira returned an incomplete sprint page for board ${board}.`);
    startAt += page.values.length;
  }
  if (candidates.length === 1 && candidates[0]) return candidates[0];
  if (candidates.length > 1) throw new Error(`Sprint number ${selector} is ambiguous on board ${board}. Enter its Jira sprint ID.`);
  throw new Error(selector ? `Sprint ${selector} was not found on board ${board}.` : `Board ${board} has no upcoming sprint.`);
}

async function boardTickets(rest: JiraRest, board: number, sprint: number) {
  const issues = new Map<string, z.infer<typeof issuePage>['issues'][number]>();
  const tokens = new Set<string>();
  let token: string | undefined;
  do {
    const page = issuePage.parse(await rest.boardSprintIssues(board, sprint, backend, token));
    for (const issue of page.issues) if (issueKey.safeParse(issue.key).success) issues.set(issue.key, issue);
    token = page.isLast ? undefined : page.nextPageToken ?? undefined;
    if (!token && page.isLast === false) throw new Error('Jira returned an incomplete board issue page.');
    if (token && tokens.has(token)) throw new Error('Jira repeated a board issue page.');
    if (token) tokens.add(token);
  } while (token);
  return [...issues.values()];
}

async function alreadyPosted(rest: JiraRest, key: string, marker: string) {
  const schema = z.object({ total: z.number().int().nonnegative(), comments: z.array(z.object({ body: z.unknown() })) });
  let startAt = 0;
  while (true) {
    const page = schema.parse(await rest.comments(key, startAt));
    if (page.comments.some(comment => JSON.stringify(comment.body)?.includes(marker))) return true;
    startAt += page.comments.length;
    if (startAt >= page.total) return false;
    if (!page.comments.length) throw new Error(`Jira returned an incomplete comment page for ${key}.`);
  }
}

async function main() {
  const rawBoards = process.env.SPRINT_BATCH_BOARDS ?? '78,109';
  const boards = [...new Set(z.array(positive).min(1).parse(rawBoards.split(',').map(id => id.trim())))];
  const selector = z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).parse(process.env.SPRINT_BATCH_SPRINT ?? '0');
  if (selector && boards.length !== 1) throw new Error('Choose a single board when specifying a sprint.');
  const publish = z.enum(['true', 'false']).parse(process.env.SPRINT_BATCH_PUBLISH?.toLowerCase() ?? 'false') === 'true';
  const listOnly = process.env.SPRINT_BATCH_LIST_ONLY?.toLowerCase() === 'true';
  const rest = JiraRest.fromEnvironment();
  if (!rest) throw new Error('Configure SPRINT_JIRA_EMAIL and SPRINT_JIRA_REST_API_TOKEN.');
  const configured = (value: string | undefined) => Boolean(value?.trim() && !value.startsWith('$('));
  const compare = process.env.SPRINT_BATCH_COMPARE?.toLowerCase() === 'true';
  const modelList = process.env.SPRINT_MODEL_REVIEW_MODELS;
  const models = modelList && configured(modelList)
    ? [...new Set(modelList.split(',').map(model => model.trim()).filter(Boolean))]
    : [];
  if (compare && (publish || listOnly)) throw new Error('Model comparison must run in its own read-only mode.');
  const useCodex = process.env.SPRINT_BATCH_USE_CODEX?.toLowerCase() === 'true';
  if (useCodex && !compare) throw new Error('Codex agent mode is only available for model comparison.');
  const compareWithCodex = compare && (useCodex || (!configured(process.env.SPRINT_MODEL_CHAT_URL) && !process.env.TF_BUILD));
  if (compare && (models.length < 2 || models.length > 8)) {
    throw new Error('Configure 2–8 distinct model names in SPRINT_MODEL_REVIEW_MODELS.');
  }
  if (compare && !compareWithCodex && !configured(process.env.SPRINT_MODEL_CHAT_URL)) {
    throw new Error('Configure the approved model endpoint for comparison on the Azure agent.');
  }
  if (!listOnly && !compare && process.env.TF_BUILD &&
      (!configured(process.env.SPRINT_MODEL_CHAT_URL) || !configured(process.env.SPRINT_MODEL))) {
    throw new Error('Configure the approved model endpoint and model for the Azure agent.');
  }
  const jira = new Jira(rest);
  const directory = resolve(process.env.SPRINT_BATCH_OUTPUT ?? '.scenario-review');
  await mkdir(directory, { recursive: true });
  const targets = await Promise.all(boards.map(async board => ({ board, sprint: await findSprint(rest, board, selector) })));
  const tickets = new Map<string, { sprintIds: Set<number>; excluded: boolean }>();
  for (const { board, sprint } of targets) {
    console.log(`Board ${board}: ${sprint.name} (Jira ID ${sprint.id})`);
    for (const issue of await boardTickets(rest, board, sprint.id)) {
      const ticket = tickets.get(issue.key) ?? { sprintIds: new Set<number>(), excluded: false };
      ticket.sprintIds.add(sprint.id);
      ticket.excluded ||= isExcludedQaOwner(issue.fields);
      tickets.set(issue.key, ticket);
    }
  }
  const results: { key: string; status: string; commentId?: string }[] = [];
  const reviews: TicketReview[] = [];
  const report = async () => {
    await writeFile(resolve(directory, 'results.json'), JSON.stringify({ targets, publish, listOnly, compare, results }, null, 2) + '\n');
    if (compare) {
      await writeFile(resolve(directory, 'model-review.html'), modelReport(reviews, targets.map(({ sprint }) => sprint.name)));
    }
  };
  await report();
  for (const [key, ticket] of [...tickets].sort(([a], [b]) => a.localeCompare(b))) {
    let result: (typeof results)[number];
    try {
      const markers = [...ticket.sprintIds].sort((a, b) => a - b).map(id => `[Scenario Review sprint ${id}]`);
      if (ticket.excluded) result = { key, status: 'excluded QA owner' };
      else if (listOnly) result = { key, status: 'eligible' };
      else if (compare) {
        const prepared = await prepareDraft(await jira.context(key));
        const outputs = await Promise.allSettled(models.map(model => generateDraft(prepared, model, compareWithCodex)));
        const review: TicketReview = { key, models: models.map((model, index) => {
          const output = outputs[index];
          return { model, draft: output?.status === 'fulfilled' ? output.value : undefined };
        }) };
        await groupEquivalentScenarios(review, (prompt, evidence) => compareWithCodex
          ? generateWithCodex(prompt, evidence, models[0])
          : generateWithEndpoint(process.env.SPRINT_MODEL_CHAT_URL!, models[0]!, prompt, evidence));
        reviews.push(review);
        if (review.groupingFailed) console.warn(`${key}: equivalence review unavailable, using normalized titles.`);
        const completed = outputs.filter(output => output.status === 'fulfilled').length;
        if (completed < models.length) process.exitCode = 1;
        result = { key, status: `model review: ${completed} of ${models.length} drafts generated` };
      }
      else if ((await Promise.all(markers.map(marker => alreadyPosted(rest, key, marker)))).some(Boolean)) {
        result = { key, status: 'existing sprint comment' };
      } else {
        const draft = await generate(await jira.context(key));
        if (!draft.canPost) result = { key, status: draft.kind };
        else if (!publish) result = { key, status: 'draft generated' };
        else {
          const commentId = await jira.post(key, `${markers.join('\n')}\n\n${draft.comment}`);
          result = { key, status: 'posted', commentId };
        }
      }
    } catch {
      result = { key, status: 'failed or write unconfirmed' };
      process.exitCode = 1;
    }
    results.push(result);
    console.log(JSON.stringify(result));
    await report();
  }
}
main().catch((error: unknown) => {
  console.error(error instanceof z.ZodError ? 'Invalid sprint inputs or unexpected Jira response.' : error instanceof Error ? error.message : 'Sprint review failed.');
  process.exitCode = 1;
});
