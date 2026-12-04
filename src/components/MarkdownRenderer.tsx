import React from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';

function renderMathHtml(latex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(latex, {
      displayMode,
      throwOnError: false,
      strict: false,
    });
  } catch {
    return latex;
  }
}

function renderInlineFormatting(text: string): React.ReactNode[] {
  // Split on inline math ($...$), inline code (`...`), bold (**...**), or italic (*...*)
  const tokens = text.split(/(\$\$[^$]+\$\$|\$[^$\n]+\$|`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g);
  return tokens.map((token, idx) => {
    if (token.startsWith('$$') && token.endsWith('$$') && token.length >= 4) {
      const html = renderMathHtml(token.slice(2, -2).trim(), true);
      return (
        <span
          key={idx}
          className="block my-3 overflow-x-auto text-center"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      );
    }
    if (token.startsWith('$') && token.endsWith('$') && token.length >= 3) {
      const html = renderMathHtml(token.slice(1, -1).trim(), false);
      return (
        <span
          key={idx}
          className="inline-block align-middle"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      );
    }
    if (token.startsWith('`') && token.endsWith('`') && token.length >= 2) {
      return (
        <code
          key={idx}
          className="px-1.5 py-0.5 text-[0.9em] font-mono-tabular bg-slate-500/15 rounded"
        >
          {token.slice(1, -1)}
        </code>
      );
    }
    if (token.startsWith('**') && token.endsWith('**') && token.length >= 4) {
      return (
        <strong key={idx} className="font-semibold">
          {token.slice(2, -2)}
        </strong>
      );
    }
    if (token.startsWith('*') && token.endsWith('*') && token.length >= 2) {
      return (
        <em key={idx} className="italic">
          {token.slice(1, -1)}
        </em>
      );
    }
    return <React.Fragment key={idx}>{token}</React.Fragment>;
  });
}

export function InlineFormattedText({ text }: { text: string }) {
  return <>{renderInlineFormatting(text)}</>;
}

export function MarkdownRenderer({ content }: { content: string }) {
  const lines = content.split('\n');
  const elements: React.ReactNode[] = [];
  let listItems: string[] = [];
  let inCodeBlock = false;
  let codeBuffer: string[] = [];
  let inMathBlock = false;
  let mathBuffer: string[] = [];

  const flushList = (keyPrefix: string) => {
    if (listItems.length === 0) return;
    elements.push(
      <ul key={`${keyPrefix}-ul`} className="list-disc pl-5 space-y-1.5 text-slate-700 leading-relaxed">
        {listItems.map((item, idx) => (
          <li key={idx}>{renderInlineFormatting(item)}</li>
        ))}
      </ul>
    );
    listItems = [];
  };

  lines.forEach((rawLine, index) => {
    const line = rawLine.trimEnd();

    if (line.trim() === '$$' && !inCodeBlock) {
      flushList(`line-${index}`);
      if (!inMathBlock) {
        inMathBlock = true;
        mathBuffer = [];
      } else {
        inMathBlock = false;
        const html = renderMathHtml(mathBuffer.join('\n').trim(), true);
        elements.push(
          <div
            key={`math-${index}`}
            className="my-3 py-2 overflow-x-auto text-center"
            dangerouslySetInnerHTML={{ __html: html }}
          />
        );
      }
      return;
    }

    if (inMathBlock) {
      mathBuffer.push(rawLine);
      return;
    }

    if (line.trim().startsWith('```')) {
      flushList(`line-${index}`);
      if (!inCodeBlock) {
        inCodeBlock = true;
        codeBuffer = [];
      } else {
        inCodeBlock = false;
        elements.push(
          <pre
            key={`code-${index}`}
            className="p-4 rounded-lg bg-slate-900 text-slate-100 text-xs font-mono-tabular overflow-x-auto"
          >
            <code>{codeBuffer.join('\n')}</code>
          </pre>
        );
      }
      return;
    }

    if (inCodeBlock) {
      codeBuffer.push(rawLine);
      return;
    }

    if (line.startsWith('### ')) {
      flushList(`line-${index}`);
      elements.push(
        <h3 key={`h3-${index}`} className="text-base font-semibold text-slate-900 pt-2">
          {renderInlineFormatting(line.slice(4))}
        </h3>
      );
      return;
    }

    if (line.startsWith('## ')) {
      flushList(`line-${index}`);
      elements.push(
        <h2 key={`h2-${index}`} className="text-lg font-semibold text-slate-900 pt-3 border-b border-slate-100 pb-1.5">
          {renderInlineFormatting(line.slice(3))}
        </h2>
      );
      return;
    }

    if (line.startsWith('# ')) {
      flushList(`line-${index}`);
      elements.push(
        <h1 key={`h1-${index}`} className="text-2xl font-bold text-slate-900 tracking-tight">
          {renderInlineFormatting(line.slice(2))}
        </h1>
      );
      return;
    }

    if (line.trimStart().startsWith('- ') || line.trimStart().startsWith('* ')) {
      listItems.push(line.trimStart().slice(2));
      return;
    }

    if (line.trim() === '') {
      flushList(`line-${index}`);
      return;
    }

    flushList(`line-${index}`);
    elements.push(
      <p key={`p-${index}`} className="text-[15px] text-slate-700 leading-relaxed font-serif-editorial">
        {renderInlineFormatting(line)}
      </p>
    );
  });

  flushList('end');

  return <div className="space-y-3">{elements}</div>;
}
