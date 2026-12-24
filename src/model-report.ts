import type { generateDraft } from './draft.js';

type Draft = Awaited<ReturnType<typeof generateDraft>>;
export type ModelResult = { model: string; draft: Draft | undefined };
export type TicketReview = { key: string; models: ModelResult[] };
const categories = ['happy', 'errors', 'validation'] as const;

const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function titleKey(title: string) {
  return title.normalize('NFKC').toLowerCase().replace(/^(verify|validate)\s+/, '')
    .replace(/[.!?]+$/, '').replace(/\s+/g, ' ').trim();
}

function ticketReport({ key, models }: TicketReview) {
  const suggestions = new Map<string, { title: string; models: Set<string> }>();
  for (const { model, draft } of models) {
    if (!draft) continue;
    for (const category of categories) {
      for (const title of draft.scenarios[category]) {
        const id = titleKey(title);
        const suggestion = suggestions.get(id) ?? { title, models: new Set<string>() };
        suggestion.models.add(model);
        suggestions.set(id, suggestion);
      }
    }
  }
  const rows = [...suggestions.values()].sort((a, b) => b.models.size - a.models.size || a.title.localeCompare(b.title))
    .map(item => `<tr><td>${escape(item.title)}</td><td>${item.models.size} of ${models.length}</td><td>${escape([...item.models].join(', '))}</td></tr>`);
  const drafts = models.map(({ model, draft }) => `<details><summary>${escape(model)} · ${escape(draft?.kind ?? 'Generation failed')}</summary>${
    draft ? `<pre>${escape(draft.comment)}</pre>` : '<p>This model returned no usable draft.</p>'
  }</details>`);
  return `<section><h2><a href="https://higidev.atlassian.net/browse/${escape(key)}">${escape(key)}</a></h2>
<p>${models.filter(result => result.draft).length} of ${models.length} models returned a draft.</p>
${rows.length ? `<table><thead><tr><th>Scenario</th><th>Suggested by</th><th>Models</th></tr></thead><tbody>${rows.join('')}</tbody></table>` : '<p>No scenarios proposed.</p>'}
<h3>Individual model drafts</h3>${drafts.join('')}</section>`;
}

export function modelReport(reviews: TicketReview[], targets: string[]) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sprint scenario review</title><style>
body{font:16px/1.55 system-ui,sans-serif;max-width:72rem;margin:2rem auto;padding:0 1rem;color:#192637;background:#fff}
section{border-top:1px solid #bcc9d8;margin-top:2rem}table{width:100%;border-collapse:collapse}
th,td{text-align:left;vertical-align:top;padding:.5rem .65rem;border-bottom:1px solid #dbe3eb}
th{background:#f0f4f8}summary{cursor:pointer;padding:.4rem}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f0f4f8;padding:1rem}
</style></head><body><h1>Sprint scenario review</h1>
<p>${escape(targets.join(', '))}</p>
<p>Each model generated a separate draft from the same evidence. Counts group matching titles after normalizing case, whitespace, the leading Verify or Validate, and terminal punctuation. Differently worded scenarios are listed separately for reviewer comparison. Failed models remain in the denominator.</p>
${reviews.length ? reviews.map(ticketReport).join('') : '<p>No eligible tickets were available for model review.</p>'}
</body></html>\n`;
}
