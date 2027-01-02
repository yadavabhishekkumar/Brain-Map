import { Fragment } from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { splitDisplayMath, splitInlineMath } from './latex';

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Render LaTeX with KaTeX — the same typesetting engine used in research papers.
function renderMath(latex, displayMode) {
  try {
    return katex.renderToString(latex, {
      throwOnError: false,
      displayMode,
      strict: false,
      trust: false,
    });
  } catch (e) {
    return `<span class="math-error">${escapeHtml(latex)}</span>`;
  }
}

// Split raw markdown into fenced ``` code blocks and regular text segments.
function splitCodeFences(text) {
  const out = [];
  const re = /```[^\n]*\n[\s\S]*?(?:```|$)/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push({ type: 'text', value: text.slice(last, m.index) });
    const raw = m[0];
    const nl = raw.indexOf('\n');
    const lang = raw.slice(3, nl).trim();
    let code = raw.slice(nl + 1);
    if (code.endsWith('```')) code = code.slice(0, -3);
    out.push({ type: 'code', lang, value: code });
    last = m.index + raw.length;
  }
  if (last < text.length) out.push({ type: 'text', value: text.slice(last) });
  return out;
}

// Render one line of text, handling **bold**, *italic*, `code`, ~~strikethrough~~,
// ==highlight==, __underline__ and $inline math$.
function inline(text, boldCounter = { n: 0 }) {
  const out = [];
  let key = 0;
  for (const seg of splitInlineMath(text)) {
    if (seg.type === 'inline') {
      out.push(
        <span
          key={key++}
          className="math-inline"
          dangerouslySetInnerHTML={{ __html: renderMath(seg.value, false) }}
        />
      );
      continue;
    }
    const parts = String(seg.value || '').split(
      /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|~~[^~]+~~|==[^=]+==|__[^_]+__)/g
    );
    for (const p of parts) {
      if (p.startsWith('**') && p.endsWith('**')) {
        const bi = boldCounter.n++ % 3;
        out.push(<strong key={key++} className={`bold-${bi}`}>{p.slice(2, -2)}</strong>);
      } else if (p.startsWith('*') && p.endsWith('*') && p.length > 2) {
        out.push(<em key={key++}>{p.slice(1, -1)}</em>);
      } else if (p.startsWith('`') && p.endsWith('`')) {
        out.push(<code key={key++} className="md-inline-code">{p.slice(1, -1)}</code>);
      } else if (p.startsWith('~~') && p.endsWith('~~') && p.length > 4) {
        out.push(<del key={key++}>{p.slice(2, -2)}</del>);
      } else if (p.startsWith('==') && p.endsWith('==') && p.length > 4) {
        out.push(<mark key={key++}>{p.slice(2, -2)}</mark>);
      } else if (p.startsWith('__') && p.endsWith('__') && p.length > 4) {
        out.push(<u key={key++}>{p.slice(2, -2)}</u>);
      } else {
        out.push(<Fragment key={key++}>{p}</Fragment>);
      }
    }
  }
  return out;
}

// Light markdown renderer: headings, rules, bullets, numbered lists, bold/italic/code,
// plus LaTeX math ($$...$$ display blocks and $...$ inline math).
export function renderMarkdown(text, colorMode = 'default', colorPlan = null) {
  const mode = colorMode || 'default';
  const elements = [];
  let key = 0;
  let bulletIndex = 0;
  const boldCounter = { n: 0 };

  const pushLine = (line) => {
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      elements.push(
        <div key={key++} className={`md-heading md-h${h[1].length}`}>
          {inline(h[2], boldCounter)}
        </div>
      );
      return;
    }
    if (/^---+$/.test(line.trim())) {
      elements.push(<hr key={key++} className="md-hr" />);
      return;
    }
    if (/^[-*•▪◦]\s+/.test(line)) {
      const idx = bulletIndex++ % 3;
      elements.push(
        <div key={key++} className={`md-li bullet-${idx}`}>
          <span className="md-bullet">•</span>
          {inline(line.replace(/^[-*•▪◦]\s+/, ''), boldCounter)}
        </div>
      );
      return;
    }
    if (/^\d{1,2}[.)]\s+/.test(line)) {
      elements.push(
        <div key={key++} className="md-li md-num">
          {inline(line, boldCounter)}
        </div>
      );
      return;
    }
    if (line.trim() === '') {
      elements.push(<div key={key++} className="md-space" />);
      return;
    }
    elements.push(
      <div key={key++} className="md-p">
        {inline(line, boldCounter)}
      </div>
    );
  };

  for (const part of splitCodeFences(String(text || ''))) {
    if (part.type === 'code') {
      elements.push(
        <div key={key++} className="md-code">
          {part.lang ? <div className="md-code-lang">{part.lang}</div> : null}
          <pre><code>{part.value}</code></pre>
        </div>
      );
      continue;
    }

    const blocks = splitDisplayMath(part.value);
    for (const block of blocks) {
      if (block.type === 'display') {
        elements.push(
          <div
            key={key++}
            className="math-display"
            dangerouslySetInnerHTML={{ __html: renderMath(block.value, true) }}
          />
        );
        continue;
      }
      block.value.split('\n').forEach(pushLine);
    }
  }

  const isAi = mode === 'ai' && colorPlan && (colorPlan.headings || colorPlan.heading);
  const wrapperClass = isAi ? 'note-colors note-colors-ai' : `note-colors note-colors-${mode}`;
  const wrapperStyle = isAi
    ? {
        '--note-heading-color': colorPlan.heading || colorPlan.headings,
        '--note-subheading-color': colorPlan.subheading || colorPlan.heading || colorPlan.headings,
        '--note-text-color': colorPlan.text,
        '--note-bullet-color': colorPlan.bullets,
        '--note-bold-color': colorPlan.bold,
      }
    : undefined;

  return (
    <div className={wrapperClass} style={wrapperStyle}>
      {elements}
    </div>
  );
}
