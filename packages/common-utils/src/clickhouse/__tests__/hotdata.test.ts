import {
  HotdataClient,
  HotdataQueryError,
  inferClickHouseType as t,
} from '../hotdata';

const ok = (body: object) =>
  jest
    .fn()
    .mockResolvedValue({ ok: true, status: 200, json: async () => body });

const mk = (fetchImpl: any) =>
  new HotdataClient({
    apiKey: 'k',
    workspaceId: 'w',
    databaseId: 'd',
    fetchImpl,
  });

describe('HotdataClient', () => {
  it('posts clickhouse-dialect SQL with params and headers, returns JSON shape', async () => {
    const f = ok({
      columns: ['a', 'b'],
      rows: [[1, 'x']],
      row_count: 1,
      query_run_id: 'q1',
    });
    const rs = await mk(f).query({
      query: 'SELECT {p:String}',
      query_params: { p: 'x' },
    });
    const [url, init] = f.mock.calls[0];
    expect(url).toBe('https://api.hotdata.dev/v1/query');
    expect(JSON.parse(init.body)).toEqual({
      sql: 'SELECT {p:String}',
      dialect: 'clickhouse',
      params: { p: 'x' },
    });
    expect(init.headers['X-Database-Id']).toBe('d');
    expect(init.headers.Authorization).toBe('Bearer k');
    const j: any = await rs.json();
    expect(j.data).toEqual([{ a: 1, b: 'x' }]);
    expect(j.meta.map((m: any) => m.name)).toEqual(['a', 'b']);
    expect(j.rows).toBe(1);
  });

  it('names unaliased expression columns the way ClickHouse does', async () => {
    const f = ok({
      columns: ['Timestamp', 'round(main.t.Duration / Float64(1000000))'],
      rows: [['2026-12-17T10:00:00', 3]],
      row_count: 1,
    });
    const j: any = await (
      await mk(f).query({
        query: 'SELECT Timestamp, round(Duration / 1e6) FROM t',
      })
    ).json();
    expect(j.meta.map((m: any) => m.name)).toEqual([
      'Timestamp',
      'round(Duration / 1e6)',
    ]);
  });

  it('types empty aggregate and time-bucket columns from the SELECT list', async () => {
    const f = ok({
      columns: ['total_spans', 'Error rate', 'status', '__hdx_time_bucket'],
      rows: [],
      row_count: 0,
    });
    const j: any = await (
      await mk(f).query({
        query:
          "SELECT count() AS total_spans, countIf(StatusCode = 'Error') / count() AS `Error rate`, StatusCode AS status, toStartOfInterval(Timestamp, INTERVAL 1 minute) AS `__hdx_time_bucket` FROM t",
      })
    ).json();
    expect(j.meta.map((m: any) => m.type)).toEqual([
      'Float64',
      'Float64',
      'Nullable(String)',
      'DateTime64(9)',
    ]);
  });

  it('types arithmetic over aggregate aliases as numeric', async () => {
    const f = ok({
      columns: ['total_spans', 'error_spans', 'Error rate'],
      rows: [],
      row_count: 0,
    });
    const j: any = await (
      await mk(f).query({
        query:
          'SELECT count() AS total_spans, countIf(x) AS error_spans, error_spans / nullIf(total_spans, 0) AS `Error rate` FROM t',
      })
    ).json();
    expect(j.meta.map((m: any) => m.type)).toEqual([
      'Float64',
      'Float64',
      'Float64',
    ]);
  });

  it('streams JSONCompactEachRowWithNamesAndTypes as names, types, then rows', async () => {
    const f = ok({
      columns: ['a', 'b'],
      rows: [
        [1, 'x'],
        [2, 'y'],
      ],
      row_count: 2,
    });
    const rs: any = await mk(f).query({
      query: 'SELECT a, b FROM t',
      format: 'JSONCompactEachRowWithNamesAndTypes',
    });
    const { value } = await rs.stream().getReader().read();
    expect(value.map((r: any) => r.json())).toEqual([
      ['a', 'b'],
      ['Int64', 'String'],
      [1, 'x'],
      [2, 'y'],
    ]);
  });

  it('types an empty OTel Timestamp column as DateTime', async () => {
    const f = ok({
      columns: ['Timestamp', 'SpanName'],
      rows: [],
      row_count: 0,
    });
    const j: any = await (
      await mk(f).query({ query: 'SELECT Timestamp, SpanName FROM t' })
    ).json();
    expect(j.meta.map((m: any) => m.type)).toEqual([
      'DateTime64(9)',
      'Nullable(String)',
    ]);
  });

  it('answers sum(total_rows) over system.tables by counting the real tables', async () => {
    const f = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ columns: ['c'], rows: [[5]], row_count: 1 }),
    });
    const j: any = await (
      await mk(f).query({
        query:
          "SELECT sum(total_rows) as total_rows FROM {a:Identifier}.{b:Identifier} WHERE ((table = 'otel_logs' AND database = 'main') OR (table = 'otel_traces' AND database = 'main') OR (table = '' AND database = 'main'))",
        query_params: { a: 'system', b: 'tables' },
      })
    ).json();
    expect(f).toHaveBeenCalledTimes(2);
    expect(j.data).toEqual([{ total_rows: 10 }]);
  });

  it('answers EXPLAIN ESTIMATE without calling Hotdata', async () => {
    const f = ok({});
    const j: any = await (
      await mk(f).query({ query: 'EXPLAIN ESTIMATE SELECT 1 FROM t' })
    ).json();
    expect(f).not.toHaveBeenCalled();
    expect(j.rows).toBe(0);
  });

  it('supports JSONEachRow and JSONCompact', async () => {
    const body = { columns: ['a'], rows: [[1], [2]], row_count: 2 };
    expect(
      await (
        await mk(ok(body)).query({ query: 'q', format: 'JSONEachRow' })
      ).json(),
    ).toEqual([{ a: 1 }, { a: 2 }]);
    const c: any = await (
      await mk(ok(body)).query({ query: 'q', format: 'JSONCompact' })
    ).json();
    expect(c.data).toEqual([[1], [2]]);
  });

  it('throws HotdataQueryError with the server message', async () => {
    const f = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: { code: 'BAD_REQUEST', message: 'nope' } }),
    });
    await expect(mk(f).query({ query: 'q' })).rejects.toThrow('nope');
    await expect(mk(f).query({ query: 'q' })).rejects.toMatchObject({
      cause: expect.any(HotdataQueryError),
    });
  });
});

describe('inferClickHouseType', () => {
  it('infers the types ClickStack branches on', () => {
    expect(t([null, 1, 2])).toBe('Int64');
    expect(t([1, 2.5])).toBe('Float64');
    expect(t(['2026-12-03T10:00:00'])).toBe('DateTime64(9)');
    expect(t(['2026-12-03 10:00:00.123'])).toBe('DateTime64(9)');
    expect(t(['2026-12-03'])).toBe('Date');
    expect(t(['api'])).toBe('String');
    expect(t([true])).toBe('Bool');
    expect(t([{ a: 'b' }])).toBe('Map(String, String)');
    expect(t([['a']])).toBe('Array(String)');
    expect(t([null])).toBe('Nullable(String)');
    expect(t([], '__hdx_time_bucket')).toBe('DateTime64(9)');
    expect(t([], 'count()')).toBe('UInt64');
    expect(t([null], 'avg(Duration)')).toBe('Float64');
  });
});
