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

function normalizeBareMathForKatex(token: string): string {
  return token
    .replace(/\^(-?[A-Za-z0-9]+)/g, '^{$1}')
    .replace(/_([A-Za-z0-9]+)/g, '_{$1}');
}

/**
 * Renders bare mathematical/chemical tokens (e.g., H_2O, CO_2, x^2, 10^-3, v_0, E_k)
 * using KaTeX while leaving normal prose and snake_case identifiers untouched.
 */
function renderBareSuperSubTokens(text: string, keyPrefix: string): React.ReactNode[] {
  const bareMathRegex =
    /(\b[A-Za-z0-9)\]]+\^(?:\{[^}]+\}|-?[A-Za-z0-9]+)|(?:[A-Z][A-Za-z0-9]*_(?:\{[^}]+\}|\d+)[A-Za-z0-9_]*)|\b[A-Za-z]_(?:\{[^}]+\}|[A-Za-z0-9]{1,4})\b)/g;

  const parts = text.split(bareMathRegex);
  if (parts.length === 1) {
    return [<React.Fragment key={keyPrefix}>{text}</React.Fragment>];
  }

  return parts.map((part, idx) => {
    if (!part) return null;
    // Check if this part matches a bare super/subscript pattern
    const isBareMath =
      /^[A-Za-z0-9)\]]+\^(?:\{[^}]+\}|-?[A-Za-z0-9]+)$/.test(part) ||
      /^[A-Z][A-Za-z0-9]*_(?:\{[^}]+\}|\d+)[A-Za-z0-9_]*$/.test(part) ||
      /^[A-Za-z]_(?:\{[^}]+\}|[A-Za-z0-9]{1,4})$/.test(part);

    if (isBareMath) {
      const normalized = normalizeBareMathForKatex(part);
      const html = renderMathHtml(normalized, false);
      return (
        <span
          key={`${keyPrefix}-bm-${idx}`}
          className="inline-block align-baseline"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      );
    }

    return <React.Fragment key={`${keyPrefix}-t-${idx}`}>{part}</React.Fragment>;
  });
}

function renderInlineFormatting(text: string): React.ReactNode[] {
  // Split on display math ($$...$$ or \[...\]), inline math ($...$ or \(...\)),
  // inline code (`...`), bold (**...**), or italic (*...*).
  const tokenRegex =
    /(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([^\n]+?\\\)|\$(?!\s)(?:[^$\n]*?[a-zA-Z\\^_=+\-*/(){}])[^$\n]*?(?<!\s)\$|`[^`]+`|\*\*[^*]+\*\*|\*[^*\n]+\*)/g;
  const tokens = text.split(tokenRegex);

  return tokens.map((token, idx) => {
    if (!token) return null;

    if (
      (token.startsWith('$$') && token.endsWith('$$') && token.length >= 4) ||
      (token.startsWith('\\[') && token.endsWith('\\]') && token.length >= 4)
    ) {
      const html = renderMathHtml(token.slice(2, -2).trim(), true);
      return (
        <span
          key={idx}
          className="block my-2.5 overflow-x-auto text-center max-w-full"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      );
    }

    if (token.startsWith('\\(') && token.endsWith('\\)') && token.length >= 4) {
      const html = renderMathHtml(token.slice(2, -2).trim(), false);
      return (
        <span
          key={idx}
          className="inline-block align-middle max-w-full overflow-x-auto"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      );
    }

    if (token.startsWith('$') && token.endsWith('$') && token.length >= 3) {
      const html = renderMathHtml(token.slice(1, -1).trim(), false);
      return (
        <span
          key={idx}
          className="inline-block align-middle max-w-full overflow-x-auto"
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
          {renderBareSuperSubTokens(token.slice(2, -2), `b-${idx}`)}
        </strong>
      );
    }

    if (token.startsWith('*') && token.endsWith('*') && token.length >= 2) {
      return (
        <em key={idx} className="italic">
          {renderBareSuperSubTokens(token.slice(1, -1), `i-${idx}`)}
        </em>
      );
    }

    return <React.Fragment key={idx}>{renderBareSuperSubTokens(token, `p-${idx}`)}</React.Fragment>;
  });
}

export function InlineFormattedText({ text }: { text: string }) {
  if (!text) return null;
  if (!text.includes('\n')) {
    return <>{renderInlineFormatting(text)}</>;
  }

  const lines = text.split('\n').filter((line) => line.trim().length > 0);
  return (
    <span className="inline-flex flex-col gap-1.5 w-full">
      {lines.map((line, i) => (
        <span key={i} className="block">
          {renderInlineFormatting(line)}
        </span>
      ))}
    </span>
  );
}

export function MarkdownRenderer({ content }: { content: string }) {
  const lines = content.split('\n');
  const elements: React.ReactNode[] = [];
  let listItems: string[] = [];
  let inCodeBlock = false;
  let codeBuffer: string[] = [];
  let inMathBlock = false;
  let mathDelimiter: '$$' | '\\]' = '$$';
  let mathBuffer: string[] = [];

  const flushList = (keyPrefix: string) => {
    if (listItems.length === 0) return;
    elements.push(
      <ul key={`${keyPrefix}-ul`} className="list-disc pl-5 space-y-1.5 text-slate-700 leading-relaxed">
        {listItems.map((item, idx) => {
          const checkboxMatch = item.match(/^\[( |x|X)\]\s+(.*)$/);
          if (checkboxMatch) {
            const checked = checkboxMatch[1].toLowerCase() === 'x';
            return (
              <li key={idx} className="list-none -ml-5 flex items-start gap-2">
                <span
                  aria-hidden="true"
                  className={`mt-1 w-3.5 h-3.5 rounded border inline-flex items-center justify-center text-[10px] shrink-0 ${
                    checked
                      ? 'bg-emerald-600 border-emerald-600 text-white'
                      : 'border-slate-300 bg-white'
                  }`}
                >
                  {checked ? '✓' : ''}
                </span>
                <span>{renderInlineFormatting(checkboxMatch[2])}</span>
              </li>
            );
          }
          return <li key={idx}>{renderInlineFormatting(item)}</li>;
        })}
      </ul>
    );
    listItems = [];
  };

  lines.forEach((rawLine, index) => {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();

    if (!inCodeBlock && !inMathBlock && (trimmed === '$$' || trimmed === '\\[')) {
      flushList(`line-${index}`);
      inMathBlock = true;
      mathDelimiter = trimmed === '\\[' ? '\\]' : '$$';
      mathBuffer = [];
      return;
    }

    if (!inCodeBlock && inMathBlock && trimmed === mathDelimiter) {
      inMathBlock = false;
      const html = renderMathHtml(mathBuffer.join('\n').trim(), true);
      elements.push(
        <div
          key={`math-${index}`}
          className="my-3 py-2 overflow-x-auto text-center"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      );
      return;
    }

    if (inMathBlock) {
      mathBuffer.push(rawLine);
      return;
    }

    // Single-line display equation: $$ ... $$ or \[ ... \]
    if (
      !inCodeBlock &&
      ((trimmed.startsWith('$$') && trimmed.endsWith('$$') && trimmed.length > 4) ||
        (trimmed.startsWith('\\[') && trimmed.endsWith('\\]') && trimmed.length > 4))
    ) {
      flushList(`line-${index}`);
      const html = renderMathHtml(trimmed.slice(2, -2).trim(), true);
      elements.push(
        <div
          key={`math-single-${index}`}
          className="my-3 py-2 overflow-x-auto text-center"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      );
      return;
    }

    if (trimmed.startsWith('```')) {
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

    if (trimmed === '') {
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
