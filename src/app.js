const byId = id => document.getElementById(id);
const jiraBase = 'https://higidev.atlassian.net/browse/';
let selected;
let draftId;
let busy = false;

async function api(path, data) {
  const response = await fetch(`/api/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'The operation failed.');
  return result;
}

function setBusy(value) {
  busy = value;
  byId('load').disabled = value;
  byId('generate').disabled = value;
  byId('post').disabled = value || !byId('approved').checked || !draftId;
  document.querySelectorAll('#tickets button').forEach(button => { button.disabled = value; });
}

function clearDraft() {
  draftId = undefined;
  byId('review').hidden = true;
  byId('approval').hidden = true;
  byId('approved').checked = false;
  byId('post').disabled = true;
  byId('draft-status').textContent = '';
}

function select(ticket, button) {
  selected = ticket;
  document.querySelectorAll('#tickets button').forEach(item => item.setAttribute('aria-pressed', String(item === button)));
  byId('heading').textContent = ticket.key;
  byId('detail').textContent = ticket.title;
  byId('jira').href = jiraBase + ticket.key;
  byId('actions').hidden = false;
  clearDraft();
}

byId('mode').addEventListener('change', () => { byId('id-block').hidden = byId('mode').value === 'current'; });
byId('load').addEventListener('click', async () => {
  const mode = byId('mode').value;
  const input = byId('ids').value.trim();
  const ids = mode === 'next' && input ? input.split(',').map(item => item.trim()) : [];
  if (ids.length && (ids.length !== 2 || ids.some(id => !/^[1-9]\d*$/.test(id)))) {
    byId('status').textContent = 'Enter two upcoming sprint IDs separated by a comma.';
    return;
  }
  setBusy(true);
  byId('status').textContent = 'Loading Jira tickets…';
  try {
    const result = await api('tickets', { mode, ids: ids.map(Number) });
    selected = undefined;
    byId('actions').hidden = true;
    byId('heading').textContent = 'Scenario draft';
    byId('detail').textContent = 'Select a ticket to generate its scenario titles.';
    clearDraft();
    const list = byId('tickets');
    list.replaceChildren();
    for (const ticket of result.tickets) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      const key = document.createElement('strong');
      key.textContent = ticket.key;
      button.type = 'button';
      button.setAttribute('aria-pressed', 'false');
      button.append(key, document.createTextNode(ticket.title));
      button.addEventListener('click', () => select(ticket, button));
      item.append(button);
      list.append(item);
    }
    if (!result.tickets.length) {
      const item = document.createElement('li');
      item.className = 'empty';
      item.textContent = 'No backend tickets matched this sprint search.';
      list.append(item);
    }
    byId('count').textContent = result.tickets.length;
    byId('query').hidden = false;
    byId('query').querySelector('pre').textContent = result.jql;
    byId('status').textContent = result.sprintIds.length
      ? `Jira sprint IDs ${result.sprintIds.join(' and ')}.` : 'Current sprint search complete.';
  } catch (error) {
    byId('status').textContent = error.message;
  } finally { setBusy(false); }
});

byId('generate').addEventListener('click', async () => {
  clearDraft();
  byId('status').textContent = `Reading Jira context and scanning automation for ${selected.key}…`;
  setBusy(true);
  try {
    const data = await api('generate', { key: selected.key });
    draftId = data.id;
    byId('target').textContent = selected.key;
    byId('comment').value = data.comment;
    byId('comment').readOnly = !data.canPost;
    byId('review').hidden = false;
    byId('approval').hidden = !data.canPost;
    byId('status').textContent = data.canPost
      ? `${data.kind} draft ready for review.` : `${data.kind}. Review the draft for details.`;
    const sources = byId('sources');
    sources.querySelector('p').textContent = `Jira: ${data.sourceKeys.join(', ')}. Scanned ${data.featureCount} feature files.`;
    const list = sources.querySelector('ul');
    list.replaceChildren(...data.matches.map(path => {
      const item = document.createElement('li');
      item.textContent = path;
      return item;
    }));
  } catch (error) {
    byId('status').textContent = error.message;
  } finally { setBusy(false); }
});

byId('comment').addEventListener('input', () => {
  byId('approved').checked = false;
  byId('post').disabled = true;
});
byId('approved').addEventListener('change', () => {
  byId('post').disabled = busy || !draftId || !byId('approved').checked || !byId('comment').value.trim();
});
byId('post').addEventListener('click', async () => {
  if (!draftId || busy || !byId('approved').checked) return;
  setBusy(true);
  byId('comment').readOnly = true;
  byId('approved').disabled = true;
  byId('draft-status').textContent = 'Posting approved comment…';
  try {
    const result = await api('post', { id: draftId, confirmed: true, comment: byId('comment').value });
    const link = document.createElement('a');
    link.href = `${jiraBase}${selected.key}?focusedCommentId=${result.commentId}`;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = 'View Jira comment';
    byId('draft-status').replaceChildren(document.createTextNode('Comment posted. '), link);
  } catch (error) {
    byId('draft-status').textContent = error.message;
  } finally {
    draftId = undefined;
    byId('approved').disabled = false;
    byId('approval').hidden = true;
    setBusy(false);
  }
});
