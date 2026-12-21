// A small Markdown renderer for chat replies. It builds React elements (never
// HTML strings), so model output can't inject markup or scripts. It covers what
// the agent writes: fenced code, headings, lists, quotes, paragraphs, inline
// code, bold, italic and http(s) links. A code fence still being streamed
// (no closing ```) renders as code up to the end.
import { memo } from "react";

const SAFE_URL = /^https?:\/\//i;
// One inline token: `code`, **bold**, *italic* / _italic_, or [text](url).
const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\s][^*\n]*\*|_[^_\s][^_\n]*_)|(\[[^\]\n]+\]\([^)\s]+\))/g;

function inline(text, keyBase) {
  const out = [];
  let last = 0;
  let i = 0;
  for (const match of text.matchAll(INLINE)) {
    if (match.index > last) out.push(text.slice(last, match.index));
    const [token, code, bold, italic, link] = match;
    const key = `${keyBase}-${i++}`;
    if (code) {
      out.push(
        <code key={key} className="rounded bg-canvas px-1 py-0.5 font-mono text-[0.85em] text-sky-300">
          {code.slice(1, -1)}
        </code>
      );
    } else if (bold) {
      out.push(<strong key={key} className="font-semibold text-slate-100">{inline(bold.slice(2, -2), key)}</strong>);
    } else if (italic) {
      out.push(<em key={key}>{inline(italic.slice(1, -1), key)}</em>);
    } else if (link) {
      const [, label, url] = link.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      out.push(
        SAFE_URL.test(url) ? (
          <a key={key} href={url} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2">
            {label}
          </a>
        ) : (
          token
        )
      );
    }
    last = match.index + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Split the text into blocks: code, heading, list, quote, paragraph. */
function parseBlocks(source) {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^\s*```\s*([\w+#.-]*)\s*$/);
    if (fence) {
      const body = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) body.push(lines[i++]);
      i++; // the closing fence (or past the end while it is still streaming)
      blocks.push({ type: "code", lang: fence[1], text: body.join("\n") });
      continue;
    }
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1].length, text: heading[2] });
      i++;
      continue;
    }
    const bullet = /^\s*[-*+]\s+/;
    const numbered = /^\s*\d+[.)]\s+/;
    if (bullet.test(line) || numbered.test(line)) {
      const ordered = numbered.test(line);
      const marker = ordered ? numbered : bullet;
      const items = [];
      while (i < lines.length && marker.test(lines[i])) {
        let item = lines[i++].replace(marker, "");
        // Indented continuation lines belong to the item.
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !bullet.test(lines[i]) && !numbered.test(lines[i])) {
          item += ` ${lines[i++].trim()}`;
        }
        items.push(item);
      }
      blocks.push({ type: "list", ordered, items });
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const quote = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ""));
      blocks.push({ type: "quote", text: quote.join("\n") });
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const para = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\s*```/.test(lines[i]) &&
      !/^#{1,4}\s/.test(lines[i]) &&
      !bullet.test(lines[i]) &&
      !numbered.test(lines[i]) &&
      !/^\s*>/.test(lines[i])
    ) {
      para.push(lines[i++]);
    }
    blocks.push({ type: "para", text: para.join("\n") });
  }
  return blocks;
}

function withBreaks(text, key) {
  return text.split("\n").flatMap((line, n) => (n ? [<br key={`${key}-br${n}`} />, ...inline(line, `${key}-${n}`)] : inline(line, `${key}-${n}`)));
}

function Markdown({ text }) {
  const blocks = parseBlocks(text || "");
  return (
    <div className="chat-markdown space-y-2 break-words">
      {blocks.map((block, n) => {
        const key = `b${n}`;
        switch (block.type) {
          case "code":
            return (
              <pre key={key} className="overflow-x-auto rounded-lg border border-line bg-canvas p-2 text-xs leading-relaxed">
                <code className="font-mono text-slate-200">{block.text}</code>
              </pre>
            );
          case "heading":
            return (
              <p key={key} className={block.level <= 2 ? "text-sm font-semibold text-slate-100" : "text-sm font-medium text-slate-200"}>
                {inline(block.text, key)}
              </p>
            );
          case "list": {
            const Tag = block.ordered ? "ol" : "ul";
            return (
              <Tag key={key} className={`space-y-1 pl-5 ${block.ordered ? "list-decimal" : "list-disc"}`}>
                {block.items.map((item, j) => (
                  <li key={`${key}-${j}`}>{inline(item, `${key}-${j}`)}</li>
                ))}
              </Tag>
            );
          }
          case "quote":
            return (
              <blockquote key={key} className="border-l-2 border-line pl-3 text-slate-400">
                {withBreaks(block.text, key)}
              </blockquote>
            );
          default:
            return <p key={key}>{withBreaks(block.text, key)}</p>;
        }
      })}
    </div>
  );
}

export default memo(Markdown);
