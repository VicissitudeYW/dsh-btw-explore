// Older cards store only the quote string. Recognize complete math delimiters
// without treating the opening dollar of another price as a closing delimiter.
export function legacyQuoteSpans(text) {
  const math = /(?<!\\)(?:\$\$(?!\$)[\s\S]+?\$\$|\$(?![\s$])(?:\\[^\n]|[^\\$\n])+?(?<!\s)\$)/gu;
  const spans = [];
  for (let match; (match = math.exec(text));) {
    const value = match[0];
    if (/^\$\d/u.test(value) && /\d/u.test(text[math.lastIndex] ?? '') && !/[\\^_={}]/u.test(value)) {
      math.lastIndex--; // The dollar before the next price may itself open a token.
      continue;
    }
    spans.push([match.index, math.lastIndex, value.startsWith('$$') ? 'display' : 'math']);
  }
  return spans;
}

// Offsets address the stored UTF-16 string, including the TeX delimiters.
// Only overrides are persisted so an ordinary selection keeps its existing
// native-card lookup key, including when it was created by an older client.
export function quoteExcerpt(text, spans, limit, compact = false) {
  let quote = text;
  const original = legacyQuoteSpans(text);
  let ranges = spans ?? original;
  if (text.length > limit) {
    let end = limit - 1;
    if (/[\uD800-\uDBFF]/u.test(text[end - 1])) end--;
    const crossing = ranges.find(([start, stop]) => start < end && stop > end);
    let suffix = '…';
    const partialMath = crossing && (crossing[2] === 'math' || crossing[2] === 'display');
    if (compact && partialMath) {
      // A board title has room for a label, while the durable selection
      // below keeps as much TeX as its text budget permits.
      end = crossing[0];
      suffix = '公式…';
      if (end + suffix.length > limit) suffix = '…';
    }
    quote = text.slice(0, end) + suffix;
    ranges = ranges.filter(([start]) => start < end)
      .map(([start, stop, kind]) => [start, Math.min(stop, end), partialMath && start === crossing[0] ? 'code' : kind]);
  }
  const inferred = quote === text ? original : legacyQuoteSpans(quote);
  return ranges.length === inferred.length && ranges.every(([start, end, kind], i) =>
    start === inferred[i][0] && end === inferred[i][1] && kind === inferred[i][2])
    ? { quote } : { quote, quoteSpans: ranges };
}
