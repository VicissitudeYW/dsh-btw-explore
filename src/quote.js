const EXPLORE_QUOTE_LIMIT = 4000;
const EXPLORE_FORMULA_SELECTOR = '.katex-display, .katex, mjx-container, math, [data-math], [data-latex], [data-tex]';
const EXPLORE_QUOTE_SKIP = 'button, input, textarea, select, [role="button"], [role="toolbar"], [contenteditable="true"], [inert], [hidden], [aria-hidden="true"], script, style, annotation, mjx-assistive-mml';

function hiddenQuoteSubtree(style) {
  return style.display === 'none' || style.contentVisibility === 'hidden';
}

function quoteEndpoint(node) {
  const element = node?.nodeType === 1 ? node : node?.parentElement;
  // KaTeX's visible glyphs are aria-hidden because its MathML twin is read
  // by screen readers. Judge the outer formula, including its ancestors.
  const formula = element?.closest(EXPLORE_FORMULA_SELECTOR);
  const content = formula ?? element;
  if (!content || content.closest(EXPLORE_QUOTE_SKIP)) return null;
  const view = content.ownerDocument.defaultView;
  for (let parent = content; parent; parent = parent.parentElement) {
    const style = view.getComputedStyle(parent);
    if (hiddenQuoteSubtree(style) || (parent === content && ['hidden', 'collapse'].includes(style.visibility))) return null;
  }
  return element;
}

function formulaSource(element) {
  const annotation = element.querySelector('annotation[encoding="application/x-tex"], annotation[encoding="application/x-latex"]');
  const source = element.querySelector('[data-math], [data-latex], [data-tex], math[alttext], math[aria-label]');
  const attributes = ['data-latex', 'data-tex', 'data-math', 'alttext', 'aria-label'];
  return [annotation?.textContent, ...attributes.map((key) => element.getAttribute(key)),
    ...attributes.map((key) => source?.getAttribute(key))].find((value) => value?.trim())?.trim();
}

function selectedFormula(node, range) {
  for (const start of [true, false]) {
    const endpoint = start ? range.startContainer : range.endContainer;
    if (!node.contains(endpoint)) continue;
    const element = endpoint.nodeType === 1 ? endpoint : endpoint.parentElement;
    const representation = element.closest('.katex-html, .katex-mathml');
    const scope = representation && node.contains(representation) ? representation : node;
    const part = node.ownerDocument.createRange();
    part.selectNodeContents(scope);
    if (start) part.setStart(endpoint, range.startOffset);
    else part.setEnd(endpoint, range.endOffset);
    if (part.collapsed || (scope.textContent && !part.toString())) return false;
  }
  return true;
}

function readableMath(node) {
  if (node.nodeType === 3) return node.data;
  if (node.nodeType !== 1 || node.matches('annotation, annotation-xml')) return '';
  const children = Array.from(node.children, readableMath);
  switch (node.localName) {
    case 'mfrac': return '(' + children[0] + ')/(' + children[1] + ')';
    case 'msub': return children[0] + '_(' + children[1] + ')';
    case 'msup': return children[0] + '^(' + children[1] + ')';
    case 'msubsup': return children[0] + '_(' + children[1] + ')^(' + children[2] + ')';
    case 'msqrt': return '√(' + children.join('') + ')';
    case 'semantics': return children[0] ?? '';
    default: return children.length ? children.join('') : node.textContent;
  }
}

function selectionQuote(selection) {
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  const ancestor = range.commonAncestorContainer;
  const element = quoteEndpoint(ancestor);
  if (!element) return null;
  const root = element.closest('pre') ?? element.closest('code') ?? element.closest(EXPLORE_FORMULA_SELECTOR) ?? ancestor;
  let text = '';
  let gap = 0;
  const spans = [];

  function append(value, kind) {
    if (!value) return;
    if (gap && text) {
      const trailing = text.endsWith('\n\n') ? 2 : Number(text.endsWith('\n'));
      const leading = value.startsWith('\n\n') ? 2 : Number(value.startsWith('\n'));
      text += '\n'.repeat(Math.max(0, gap - trailing - leading));
    }
    gap = 0;
    const start = text.length;
    text += value;
    if (!kind) return;
    const previous = spans.at(-1);
    if ((kind === 'pre' || kind === 'code') && previous?.[1] === start && previous[2] === kind) previous[1] = text.length;
    else spans.push([start, text.length, kind]);
  }

  function visit(node, code, hiddenText = false) {
    if (!range.intersectsNode(node)) return;
    if (node.nodeType === 3) {
      if (hiddenText) return;
      const start = node === range.startContainer ? range.startOffset : 0;
      const end = node === range.endContainer ? range.endOffset : node.length;
      const value = node.data.slice(start, end);
      if (code || !gap || value.trim()) append(value, code);
      return;
    }
    if (node.nodeType !== 1 || node.matches(EXPLORE_QUOTE_SKIP)) return;
    const style = node.ownerDocument.defaultView.getComputedStyle(node);
    if (hiddenQuoteSubtree(style)) return;
    if (style.visibility === 'hidden' || style.visibility === 'collapse') {
      for (const child of node.childNodes) visit(child, code, true);
      return;
    }
    if (!code && node.matches(EXPLORE_FORMULA_SELECTOR)) {
      if (!selectedFormula(node, range)) return;
      const tex = formulaSource(node);
      if (!tex) {
        const math = node.localName === 'math' ? node : node.querySelector('math');
        append(math ? readableMath(math) : node.querySelector('.katex-html, mjx-math')?.textContent);
        return;
      }
      const display = node.closest('.katex-display, mjx-container[display="true"], math[display="block"], [data-display-mode="display"]');
      if (display) gap = 2;
      append(display ? '$$\n' + tex + '\n$$' : '$' + tex + '$', display ? 'display' : 'math');
      if (display) gap = 2;
      return;
    }
    if (node.localName === 'br') { append('\n', code); return; }
    if (node.localName === 'img') { append(node.getAttribute('alt'), code); return; }
    const lines = node.matches('p, h1, h2, h3, h4, h5, h6, blockquote, pre, table') ? 2
      : Number(node.matches('li, ul, ol, tr, div, section, dt, dd'));
    gap = Math.max(gap, lines);
    if (node.localName === 'tr') {
      const cells = Array.from(node.cells).filter((cell) => range.intersectsNode(cell));
      cells.forEach((cell, i) => {
        if (i) { gap = 0; append('\t'); }
        visit(cell, code);
      });
    } else {
      const codeKind = code ?? (node.localName === 'pre' || node.localName === 'code' ? node.localName : undefined);
      for (const child of node.childNodes) visit(child, codeKind);
    }
    gap = Math.max(gap, lines);
  }
  visit(root);
  if (!text.trim()) return null;
  // Indentation selected inside code is content. Trim only unstyled edges.
  const start = Math.min(text.length - text.trimStart().length, spans[0]?.[0] ?? text.length);
  const end = Math.max(text.trimEnd().length, spans.at(-1)?.[1] ?? 0);
  return quoteExcerpt(text.slice(start, end), spans.map(([a, b, kind]) => [a - start, b - start, kind]), EXPLORE_QUOTE_LIMIT);
}

function renderQuote(text, Markdown, spans = legacyQuoteSpans(text)) {
  if (!spans.length) return text;
  const parts = [];
  let offset = 0;
  for (const [start, end, kind] of spans) {
    const before = text.slice(offset, start);
    parts.push(before && !before.trim() && (kind === 'display' || kind === 'pre')
      ? h('span', { key: 'gap-' + start, className: 'dsh-btw-quote-gap' }, before) : before);
    const value = text.slice(start, end);
    if (kind === 'code' || kind === 'pre') {
      const code = h('code', { key: start, className: 'dsh-btw-quote-code' }, value);
      parts.push(kind === 'pre' ? h('pre', { key: start, className: 'dsh-btw-quote-pre' }, code) : code);
    } else if (Markdown) {
      parts.push(h('div', { key: start, className: 'dsh-btw-quote-' + kind },
        h(Markdown, { text: value, labels: {}, streaming: false, variant: 'body' })));
    } else parts.push(value);
    offset = end;
  }
  parts.push(text.slice(offset));
  return parts;
}
