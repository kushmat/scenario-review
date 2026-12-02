type Node = {
  type: string;
  attrs?: Record<string, string | number>;
  content?: Node[];
  text?: string;
  marks?: { type: string; attrs?: { href: string } }[];
};

function inline(value: string): Node[] {
  const nodes: Node[] = [];
  const pattern = /\*\*([^*]+)\*\*|`([^`]+)`|https?:\/\/[^\s<>"`]+/g;
  let offset = 0;
  const appendText = (text: string) => {
    if (text) nodes.push({ type: 'text', text });
  };
  for (const match of value.matchAll(pattern)) {
    appendText(value.slice(offset, match.index));
    const target = URL.parse(match[0]);
    if (match[1]) nodes.push({ type: 'text', text: match[1], marks: [{ type: 'strong' }] });
    else if (match[2]) nodes.push({ type: 'text', text: match[2], marks: [{ type: 'code' }] });
    else if (target) nodes.push({ type: 'text', text: match[0], marks: [{ type: 'link', attrs: { href: target.href } }] });
    else appendText(match[0]);
    offset = match.index + match[0].length;
  }
  appendText(value.slice(offset));
  return nodes;
}

const ordered = /^(\d+)\.\s+(.+)$/;
const unordered = /^[-*+]\s+(.+)$/;
const heading = /^(#{1,6})\s+(.+)$/;
const fence = /^`{3,}([\w-]*)\s*$/;

export function jiraCommentDocument(markdown: string) {
  const lines = markdown.split(/\r?\n/);
  const content: Node[] = [];
  for (let i = 0; i < lines.length;) {
    const line = lines[i++]!;
    if (!line.trim()) continue;
    const opening = line.match(fence);
    const title = line.match(heading);
    const number = line.match(ordered);
    const item = line.match(unordered);
    if (opening) {
      const size = line.match(/^`+/)![0].length;
      const close = new RegExp('^`{' + size + ',}\\s*$');
      const code: string[] = [];
      while (i < lines.length && !close.test(lines[i]!)) code.push(lines[i++]!);
      if (i < lines.length) i++;
      content.push({
        type: 'codeBlock',
        ...(opening[1] ? { attrs: { language: opening[1] } } : {}),
        content: code.join('\n') ? [{ type: 'text', text: code.join('\n') }] : [],
      });
    } else if (title) {
      content.push({ type: 'heading', attrs: { level: title[1]!.length }, content: inline(title[2]!) });
    } else if (number || item) {
      const items = [number?.[2] ?? item![1]!];
      const pattern = number ? ordered : unordered;
      while (i < lines.length) {
        const next = lines[i]!.match(pattern);
        if (!next) break;
        items.push(next[number ? 2 : 1]!);
        i++;
      }
      content.push({
        type: number ? 'orderedList' : 'bulletList',
        ...(number ? { attrs: { order: Number(number[1]) } } : {}),
        content: items.map(text => ({ type: 'listItem', content: [{ type: 'paragraph', content: inline(text) }] })),
      });
    } else {
      content.push({ type: 'paragraph', content: inline(line) });
    }
  }
  return { type: 'doc', version: 1, content };
}
