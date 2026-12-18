import type { BaseResultSet, DataFormat } from '@clickhouse/client-common';
import { z } from 'zod/v3';

import {
  emptyColumnTypeHints,
  rewriteForHotdata,
  selectListItems,
} from './hotdataRewrites';
import {
  BaseClickhouseClient,
  ClickhouseClientOptions,
  QueryInputs,
} from './index';

export type HotdataClientOptions = ClickhouseClientOptions & {
  /** Hotdata API key (sent as a Bearer token). Falls back to `password`. */
  apiKey?: string;
  /** API base URL. Defaults to `host`, then https://api.hotdata.dev/v1 */
  apiUrl?: string;
  workspaceId: string;
  /** Instant database id queries run inside (X-Database-Id). */
  databaseId: string;
  /** Injectable for tests. */
  fetchImpl?: typeof fetch;
};

export type HotdataQueryResponse = {
  columns: string[];
  rows: unknown[][];
  row_count: number;
  total_row_count?: number;
  truncated?: boolean;
  execution_time_ms?: number;
  query_run_id?: string;
  /** Set by the client from the SELECT list; used when a column has no values. */
  column_type_hints?: (string | undefined)[];
};

const hotdataQueryResponseSchema = z.object({
  columns: z.array(z.string()),
  rows: z.array(z.array(z.unknown())),
  row_count: z.number(),
  total_row_count: z.number().optional(),
  truncated: z.boolean().optional(),
  execution_time_ms: z.number().optional(),
  query_run_id: z.string().optional(),
  column_type_hints: z.array(z.string().optional()).optional(),
});

const errorEnvelopeSchema = z.object({
  error: z
    .object({ message: z.string().optional(), code: z.string().optional() })
    .optional(),
});

const DEFAULT_API_URL = 'https://api.hotdata.dev/v1';

const quoteIdent = (v: unknown) => `"${String(v).replace(/"/g, '""')}"`;

/**
 * Hotdata's transpiler does not bind `{x:Identifier}` params, so inline them
 * (quoted, so mixed-case names survive). Other param types are bound server-side.
 */
export function inlineIdentifierParams(
  sql: string,
  params: Record<string, any>,
): { sql: string; params: Record<string, any> } {
  const rest = new Map(Object.entries(params));
  const out = sql.replace(/\{(\w+):Identifier\}/g, (_m, k: string) => {
    const v = rest.get(k);
    rest.delete(k);
    return quoteIdent(v);
  });
  return { sql: out, params: Object.fromEntries(rest) };
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}[\d.:+Z-]*$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Hotdata's JSON results carry column names but no types, while ClickStack's
 * UI picks number, time and group-by columns from `meta[].type`. Infer a
 * ClickHouse type from the first non-null value in the column.
 */
export function inferClickHouseType(values: unknown[], name?: string): string {
  const v = values.find(x => x != null);
  // An empty window has no values to infer from, but charts throw unless the
  // time bucket is a DateTime and a value column is numeric, which fails the
  // whole chart. Fall back on what the column name says it is.
  if (v === undefined) {
    if (name === '__hdx_time_bucket') return 'DateTime64(9)';
    if (name && /^count\(/i.test(name)) return 'UInt64';
    if (name && /^(sum|avg|min|max|quantile\w*)\(/i.test(name))
      return 'Float64';
    return 'Nullable(String)';
  }
  if (typeof v === 'boolean') return 'Bool';
  if (typeof v === 'number') {
    return values.every(x => x == null || Number.isInteger(x))
      ? 'Int64'
      : 'Float64';
  }
  if (Array.isArray(v)) return 'Array(String)';
  if (typeof v === 'object') return 'Map(String, String)';
  if (typeof v === 'string') {
    if (ISO_TIMESTAMP.test(v)) return 'DateTime64(9)';
    if (ISO_DATE.test(v)) return 'Date';
  }
  return 'String';
}

/** Map an Arrow/DataFusion type name (information_schema) to a ClickHouse type. */
export function toClickHouseType(arrow: string): string {
  const t = arrow.trim();
  if (t.startsWith('Map(')) return 'Map(String, String)';
  if (t.startsWith('List(') || t.startsWith('LargeList('))
    return 'Array(String)';
  if (t.startsWith('Timestamp')) return 'DateTime64(9)';
  if (t.startsWith('Date')) return 'Date';
  if (t.startsWith('Decimal')) return 'Decimal(38, 9)';
  if (t.startsWith('Utf8') || t === 'LargeUtf8') return 'String';
  if (t.startsWith('Int') || t.startsWith('UInt') || t.startsWith('Float'))
    return t
      .replace(/^UInt(\d+)$/, 'UInt$1')
      .replace(/^Float(\d+)$/, 'Float$1');
  if (t === 'Boolean') return 'Bool';
  return 'String';
}

export class HotdataQueryError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'HotdataQueryError';
  }
}

/**
 * Result set shim over a Hotdata query response. Implements the subset of
 * @clickhouse/client's BaseResultSet that ClickStack uses: json(), text(),
 * stream(), close() and query_id.
 *
 * Hotdata returns column names but no ClickHouse types, so `meta[].type` is
 * inferred from the values (see inferClickHouseType).
 */
export class HotdataResultSet {
  constructor(
    private readonly res: HotdataQueryResponse,
    private readonly format: string,
  ) {
    this.query_id = res.query_run_id ?? '';
  }
  readonly query_id: string;

  private objects(): Record<string, unknown>[] {
    const { columns, rows } = this.res;
    return rows.map(r =>
      Object.fromEntries(columns.map((c, i) => [c, r.at(i)] as const)),
    );
  }

  private columnMeta(): { name: string; type: string }[] {
    const { columns, rows } = this.res;
    const hints = this.res.column_type_hints;
    return columns.map((name, i) => {
      const inferred = inferClickHouseType(
        rows.map(r => r.at(i)),
        name,
      );
      return {
        name,
        type:
          inferred === 'Nullable(String)'
            ? (hints?.at(i) ?? inferred)
            : inferred,
      };
    });
  }

  private jsonBody() {
    const { rows } = this.res;
    const f = this.format;
    if (f === 'JSONEachRow') return this.objects();
    if (f === 'JSONCompactEachRow') return rows;
    const base = {
      meta: this.columnMeta(),
      rows: this.res.row_count,
      rows_before_limit_at_least: this.res.total_row_count,
      statistics: {
        elapsed: (this.res.execution_time_ms ?? 0) / 1000,
        rows_read: this.res.total_row_count ?? this.res.row_count,
        bytes_read: 0,
      },
    };
    if (f === 'JSONCompact') return { ...base, data: rows };
    return { ...base, data: this.objects() };
  }

  async json<T = unknown>(): Promise<T> {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- BaseResultSet.json<T> contract; shape is fixed per format by jsonBody
    return this.jsonBody() as unknown as T;
  }

  async text(): Promise<string> {
    const f = this.format;
    if (f.startsWith('JSON')) {
      if (f.endsWith('EachRow')) {
        const body = this.jsonBody();
        return (Array.isArray(body) ? body : [])
          .map(r => JSON.stringify(r))
          .join('\n');
      }
      return JSON.stringify(this.jsonBody());
    }
    // TabSeparated* family
    return this.res.rows
      .map(r => r.map(v => (v == null ? '\\N' : String(v))).join('\t'))
      .join('\n');
  }

  stream(): ReadableStream {
    const { columns, rows } = this.res;
    // ClickStack's results table reads this format as a header of names, then
    // types, then one array per row; row objects here render as blank cells.
    const lines =
      this.format === 'JSONCompactEachRowWithNamesAndTypes'
        ? [columns, this.columnMeta().map(m => m.type), ...rows].map(r =>
            JSON.stringify(r),
          )
        : this.format === 'JSONCompactEachRow'
          ? rows.map(r => JSON.stringify(r))
          : rows.map(r => this.objectsRow(r));
    return new ReadableStream({
      start(controller) {
        controller.enqueue(
          lines.map(text => ({ text, json: () => JSON.parse(text) })),
        );
        controller.close();
      },
    });
  }

  private objectsRow(r: unknown[]) {
    return JSON.stringify(
      Object.fromEntries(this.res.columns.map((c, i) => [c, r.at(i)] as const)),
    );
  }

  close() {}
}

/**
 * Runs ClickStack's ClickHouse SQL on Hotdata using the server-side
 * `dialect: "clickhouse"` transpiler. `{name:Type}` placeholders are bound
 * server-side via the `params` field, so SQL is sent unmodified.
 */
export class HotdataClient extends BaseClickhouseClient {
  private readonly apiKey: string;
  private readonly apiUrl: string;
  private readonly workspaceId: string;
  private readonly databaseId: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: HotdataClientOptions) {
    super(options);
    this.apiKey = options.apiKey ?? options.password ?? '';
    this.apiUrl = (options.apiUrl ?? options.host ?? DEFAULT_API_URL).replace(
      /\/$/,
      '',
    );
    this.workspaceId = options.workspaceId;
    this.databaseId = options.databaseId;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async close(): Promise<void> {}

  private async raw(
    sql: string,
    signal?: AbortSignal,
  ): Promise<HotdataQueryResponse> {
    const res = await this.fetchImpl(`${this.apiUrl}/query`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
        'X-Workspace-Id': this.workspaceId,
        'X-Database-Id': this.databaseId,
      },
      body: JSON.stringify({ sql }),
      signal,
    });
    const body: any = await res.json().catch(() => ({}));
    if (!res.ok || body.error) {
      throw new HotdataQueryError(
        body?.error?.message ?? `HTTP ${res.status}`,
        res.status,
        body?.error?.code,
      );
    }
    return body;
  }

  /**
   * ClickStack's Metadata class introspects through ClickHouse system tables
   * and DESCRIBE. Hotdata has none of those, so DESCRIBE and system.tables are
   * answered from information_schema and the tuning/storage system tables
   * (settings, parts, indices, engines) return empty results so callers fall
   * back to defaults. Returns undefined for ordinary queries.
   */
  private async emulateSystemQuery(
    query: string,
    params: Record<string, any>,
    signal?: AbortSignal,
  ): Promise<HotdataQueryResponse | undefined> {
    const { sql } = inlineIdentifierParams(query, params);
    const lit = (v: string) => `'${v.replace(/'/g, "''")}'`;
    const describe =
      // oxlint-disable-next-line security/detect-unsafe-regex -- anchored, single-pass DESCRIBE matcher over a short SQL statement
      /^\s*DESCRIBE\s+(?:TABLE\s+)?(?:"?([\w.-]+)"?\.)?"?([\w.-]+)"?\s*$/i.exec(
        sql.replace(/`/g, '"'),
      );
    if (describe) {
      const [, db = 'default', table] = describe;
      const r = await this.raw(
        `SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = ${lit(
          db,
        )} AND table_name = ${lit(table)} ORDER BY ordinal_position`,
        signal,
      );
      return {
        columns: [
          'name',
          'type',
          'default_type',
          'default_expression',
          'comment',
          'codec_expression',
          'ttl_expression',
        ],
        rows: r.rows.map(([n, t]) => [
          n,
          toClickHouseType(String(t)),
          '',
          '',
          '',
          '',
          '',
        ]),
        row_count: r.rows.length,
      };
    }
    // Identifier params are inlined quoted (`"system"."tables"`), so match both.
    const sys = /(?:^|[^\w"])"?system"?\."?(\w+)"?/i.exec(sql);
    if (!sys) return undefined;
    const name = sys[1].toLowerCase();
    // The onboarding checklist asks whether any source table has rows.
    if (name === 'tables' && /\bsum\s*\(\s*total_rows\s*\)/i.test(sql)) {
      let total = 0;
      for (const m of sql.matchAll(
        /table\s*=\s*'([^']+)'\s+AND\s+database\s*=\s*'([^']+)'/gi,
      )) {
        const r = await this.raw(
          `SELECT count(*) FROM ${quoteIdent(m[2])}.${quoteIdent(m[1])}`,
          signal,
        );
        total += Number(r.rows[0]?.[0] ?? 0);
      }
      return {
        columns: ['total_rows'],
        rows: [[total]],
        row_count: 1,
      };
    }
    if (name === 'tables') {
      const db = /database\s*=\s*'([^']*)'/i.exec(sql)?.[1];
      const tbl = /\bname\s*=\s*'([^']*)'/i.exec(sql)?.[1];
      const where = [
        db && `table_schema = ${lit(db)}`,
        tbl && `table_name = ${lit(tbl)}`,
      ]
        .filter(Boolean)
        .join(' AND ');
      const r = await this.raw(
        `SELECT table_schema, table_name FROM information_schema.tables${
          where ? ` WHERE ${where}` : ''
        }`,
        signal,
      );
      return {
        columns: [
          'database',
          'name',
          'engine',
          'engine_full',
          'create_table_query',
          'sorting_key',
          'primary_key',
          'partition_key',
          'total_rows',
          'total_bytes',
        ],
        rows: r.rows.map(([d, n]) => [
          d,
          n,
          'Hotdata',
          'Hotdata',
          '',
          '',
          '',
          '',
          0,
          0,
        ]),
        row_count: r.rows.length,
      };
    }
    return { columns: [], rows: [], row_count: 0 };
  }

  /**
   * Runs a query and returns Hotdata's raw response. The API proxy uses this so
   * the browser never sees the API key.
   */
  async queryRaw({
    query,
    query_params = {},
    abort_signal,
  }: {
    query: string;
    query_params?: Record<string, any>;
    abort_signal?: AbortSignal;
  }): Promise<HotdataQueryResponse> {
    this.logQuery(query, query_params);
    const emulated = await this.emulateSystemQuery(
      query,
      query_params,
      abort_signal,
    );
    if (emulated) return emulated;
    // ClickStack only checks that EXPLAIN ESTIMATE succeeds; Hotdata has no
    // EXPLAIN in the clickhouse dialect and answers 500.
    if (/^\s*EXPLAIN\s+ESTIMATE\b/i.test(query)) {
      return {
        columns: ['database', 'table', 'parts', 'rows', 'marks'],
        rows: [],
        row_count: 0,
      };
    }
    const inlined = inlineIdentifierParams(query, query_params);
    // ClickHouse trailing `FORMAT X` / SETTINGS are accepted and ignored by the
    // transpiler, so the SQL goes through otherwise unchanged.
    const res = await this.fetchImpl(`${this.apiUrl}/query`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
        'X-Workspace-Id': this.workspaceId,
        'X-Database-Id': this.databaseId,
      },
      body: JSON.stringify({
        sql: rewriteForHotdata(inlined.sql),
        dialect: 'clickhouse',
        params: inlined.params,
      }),
      signal: abort_signal,
    });
    const raw: unknown = await res.json().catch(() => ({}));
    const env = errorEnvelopeSchema.safeParse(raw);
    const err = env.success ? env.data.error : undefined;
    if (!res.ok || err) {
      throw new HotdataQueryError(
        err?.message ?? `Hotdata query failed (HTTP ${res.status})`,
        res.status,
        err?.code,
      );
    }
    const parsed = hotdataQueryResponseSchema.safeParse(raw);
    if (!parsed.success) {
      throw new HotdataQueryError(
        'Hotdata returned a malformed query response',
        res.status,
      );
    }
    const body = parsed.data;
    const items = selectListItems(inlined.sql);
    if (items && items.length === body.columns.length) {
      body.columns = items.map(i => i.name);
      body.column_type_hints = emptyColumnTypeHints(items);
    }
    return body;
  }

  protected async __query<Format extends DataFormat>({
    query,
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- default generic value
    format = 'JSON' as Format,
    query_params = {},
    abort_signal,
  }: QueryInputs<Format>): Promise<BaseResultSet<ReadableStream, Format>> {
    const body = await this.queryRaw({ query, query_params, abort_signal });
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- shim implements the used subset
    return new HotdataResultSet(body, format) as unknown as BaseResultSet<
      ReadableStream,
      Format
    >;
  }
}
