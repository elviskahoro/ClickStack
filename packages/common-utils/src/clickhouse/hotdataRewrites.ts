/**
 * Interim SQL rewrites for gaps in Hotdata's clickhouse dialect. Each one maps
 * to an upstream issue (hotdata-dev/hotdata-cli) and a tracking issue in this
 * repo; delete the rewrite when the upstream issue closes.
 */

const splitQuoted = (sql: string): { text: string; quoted: boolean }[] => {
  const out: { text: string; quoted: boolean }[] = [];
  let i = 0;
  let buf = '';
  while (i < sql.length) {
    const c = sql.charAt(i);
    if (c === "'") {
      if (buf) out.push({ text: buf, quoted: false });
      buf = '';
      let j = i + 1;
      while (j < sql.length) {
        if (sql.charAt(j) === '\\') j += 2;
        else if (sql.charAt(j) === "'" && sql.charAt(j + 1) === "'") j += 2;
        else if (sql.charAt(j) === "'") break;
        else j++;
      }
      out.push({ text: sql.slice(i, j + 1), quoted: true });
      i = j + 1;
    } else {
      buf += c;
      i++;
    }
  }
  if (buf) out.push({ text: buf, quoted: false });
  return out;
};

/** Split the top-level comma-separated args starting just after `(` at `start`. */
const parseArgs = (
  s: string,
  start: number,
): { args: string[]; end: number } | undefined => {
  const args: string[] = [];
  let depth = 0;
  let cur = '';
  for (let i = start; i < s.length; i++) {
    const c = s.charAt(i);
    if (c === '(' || c === '[') depth++;
    if (c === ')' || c === ']') {
      if (depth === 0) {
        args.push(cur.trim());
        return { args, end: i };
      }
      depth--;
    }
    if (c === ',' && depth === 0) {
      args.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  return undefined;
};

/** Replace calls `name(a, b)` using `fn`, innermost-safe by recursing on args. */
const rewriteCall = (
  s: string,
  name: string,
  arity: number,
  fn: (args: string[]) => string,
): string => {
  // oxlint-disable-next-line security/detect-non-literal-regexp -- name is a fixed internal function name
  const re = new RegExp(`\\b${name}\\s*\\(`, 'i');
  let out = '';
  let rest = s;
  for (;;) {
    const m = re.exec(rest);
    if (!m) return out + rest;
    const open = m.index + m[0].length;
    const parsed = parseArgs(rest, open);
    if (!parsed || parsed.args.length !== arity) {
      out += rest.slice(0, open);
      rest = rest.slice(open);
      continue;
    }
    const args = parsed.args.map(a => rewriteCall(a, name, arity, fn));
    out += rest.slice(0, m.index) + fn(args);
    rest = rest.slice(parsed.end + 1);
  }
};

const BARE_IDENT = /^[A-Za-z_][\w]*$/;

export function rewriteForHotdata(sql: string): string {
  // Hide string literals behind placeholders so rewrites never touch them and
  // call arguments containing literals stay contiguous.
  const lits: string[] = [];
  let t = splitQuoted(sql)
    .map(({ text, quoted }) => {
      if (!quoted) return text;
      lits.push(text);
      return `\u0000${lits.length - 1}\u0000`;
    })
    .join('');
  // hotdata-cli#388: bitAnd/bitOr/bitXor are not mapped.
  t = rewriteCall(t, 'bitAnd', 2, ([a, b]) => `((${a}) & (${b}))`);
  t = rewriteCall(t, 'bitOr', 2, ([a, b]) => `((${a}) | (${b}))`);
  t = rewriteCall(t, 'bitXor', 2, ([a, b]) => `((${a}) # (${b}))`);
  // hotdata-cli#387: mapContains is not defined.
  t = rewriteCall(t, 'mapContains', 2, ([m, k]) => `(${m}[${k}] IS NOT NULL)`);
  // hotdata-cli#391: array set predicates and functional operators.
  t = rewriteCall(t, 'hasAny', 2, ([a, b]) => `arrays_overlap(${a}, ${b})`);
  t = rewriteCall(t, 'hasAll', 2, ([a, b]) => `array_has_all(${a}, ${b})`);
  t = rewriteCall(t, 'divide', 2, ([a, b]) => `((${a}) / (${b}))`);
  t = rewriteCall(t, 'plus', 2, ([a, b]) => `((${a}) + (${b}))`);
  t = rewriteCall(t, 'minus', 2, ([a, b]) => `((${a}) - (${b}))`);
  t = rewriteCall(t, 'multiply', 2, ([a, b]) => `((${a}) * (${b}))`);
  t = rewriteCall(t, 'negate', 1, ([a]) => `(-(${a}))`);
  // hotdata-cli#394: indexHint only steers MergeTree index use; it never
  // changes results, so it is always true here.
  t = rewriteCall(t, 'indexHint', 1, () => 'true');
  // hotdata-cli#386: LIMIT n BY loses identifier case; quote bare names.
  t = t.replace(
    // oxlint-disable-next-line security/detect-unsafe-regex -- lazy bounded class followed by a lookahead; no catastrophic backtracking on SQL input
    /\bLIMIT\s+(\d+)(\s+OFFSET\s+\d+)?\s+BY\s+([\w\s,."]+?)(?=\s+(?:SETTINGS|FORMAT|UNION|LIMIT|OFFSET)\b|\s*\)|\s*$|;)/gi,
    (_m, n, off, cols: string) =>
      `LIMIT ${n}${off ?? ''} BY ${cols
        .split(',')
        .map(c => (BARE_IDENT.test(c.trim()) ? `"${c.trim()}"` : c.trim()))
        .join(', ')}`,
  );
  // eslint-disable-next-line no-control-regex -- NUL marks a hidden string literal
  return t.replace(/\u0000(\d+)\u0000/g, (_m, i) => lits[Number(i)]);
}

/**
 * Output column names of a plain `SELECT a, b AS c FROM ...`, as ClickHouse
 * names them: the alias, else the expression text as written. Hotdata names
 * unaliased expressions its own way (`round(main.t.Duration / Float64(1000000))`),
 * so ClickStack cannot match the columns to its rows. Returns undefined for
 * anything that is not a simple SELECT list (WITH, `*`, no FROM).
 */
export function selectListItems(
  sql: string,
): { name: string; expr: string }[] | undefined {
  const lits: string[] = [];
  const t = splitQuoted(sql)
    .map(({ text, quoted }) => {
      if (!quoted) return text;
      lits.push(text);
      return `\u0000${lits.length - 1}\u0000`;
    })
    .join('');
  const select = /^\s*SELECT\b/i.exec(t);
  if (!select) return undefined;
  let start = select[0].length;
  while (/\s/.test(t.charAt(start))) start++;
  if (/^DISTINCT\s/i.test(t.slice(start, start + 9))) {
    start += 8;
    while (/\s/.test(t.charAt(start))) start++;
  }
  const items: string[] = [];
  let depth = 0;
  let cur = '';
  let i = start;
  let closed = false;
  for (; i < t.length; i++) {
    const c = t.charAt(i);
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    if (depth === 0) {
      if (c === ',') {
        items.push(cur);
        cur = '';
        continue;
      }
      if (/\s/.test(c) && /^\s+FROM\b/i.test(t.slice(i))) {
        closed = true;
        break;
      }
    }
    cur += c;
  }
  if (!closed) return undefined;
  items.push(cur);
  const restore = (x: string) =>
    // eslint-disable-next-line no-control-regex -- NUL marks a hidden string literal
    x.replace(/\u0000(\d+)\u0000/g, (_m, n) => lits[Number(n)]);
  const out: { name: string; expr: string }[] = [];
  for (const raw of items) {
    const item = raw.trim();
    if (!item || item === '*' || /(^|\.)\*$/.test(item)) return undefined;
    const alias = /\s+AS\s+(`[^`]+`|"[^"]+"|\w+)$/i.exec(item);
    const expr = restore(alias ? item.slice(0, alias.index) : item).trim();
    out.push({
      name: alias ? restore(alias[1].replace(/^[`"]|[`"]$/g, '')).trim() : expr,
      expr,
    });
  }
  return out;
}

export const selectListNames = (sql: string): string[] | undefined =>
  selectListItems(sql)?.map(i => i.name);

// OTel tables' time columns. An empty page cannot show a type, and if it wins
// the race the results table renders raw ISO strings instead of dates.
const TIMESTAMP_COLUMN = /^(Timestamp|TimestampTime)$/;

const AGGREGATE_CALL =
  /\b(count|sum|avg|min|max|any|median|uniq\w*|quantile\w*|stddev\w*|var\w*)(If|Merge|State)?\s*\(/i;

/**
 * Types for columns Hotdata returns with no values (an empty chart window),
 * where inferring from values is impossible and ClickStack's chart code throws
 * unless a numeric column exists. Only what the SELECT expression makes certain.
 */
export function emptyColumnTypeHints(
  items: { name: string; expr: string }[],
): (string | undefined)[] {
  const base = items.map(({ name, expr }): string | undefined => {
    if (name === '__hdx_time_bucket' || TIMESTAMP_COLUMN.test(expr)) {
      return 'DateTime64(9)';
    }
    if (AGGREGATE_CALL.test(expr)) return 'Float64';
    return undefined;
  });
  // Arithmetic over other numeric columns of the same SELECT (an error rate
  // computed as `error_spans / total_spans`) is numeric too.
  const numeric = new Set(
    items.filter((_, i) => base.at(i) === 'Float64').map(i => i.name),
  );
  for (let changed = true; changed;) {
    changed = false;
    for (const { name, expr } of items) {
      if (numeric.has(name) || /['"`]/.test(expr)) continue;
      const identifiers = expr.replace(/\w+\s*\(/g, '(').match(/[A-Za-z_]\w*/g);
      if (identifiers?.some(id => numeric.has(id))) {
        numeric.add(name);
        changed = true;
      }
    }
  }
  return items.map(
    ({ name }, i) => base.at(i) ?? (numeric.has(name) ? 'Float64' : undefined),
  );
}
