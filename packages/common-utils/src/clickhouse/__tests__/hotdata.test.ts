import { HotdataClient, HotdataQueryError } from "../hotdata";

const ok = (body: object) =>
  jest
    .fn()
    .mockResolvedValue({ ok: true, status: 200, json: async () => body });

const mk = (fetchImpl: any) =>
  new HotdataClient({
    apiKey: "k",
    workspaceId: "w",
    databaseId: "d",
    fetchImpl,
  });

describe("HotdataClient", () => {
  it("posts clickhouse-dialect SQL with params and headers, returns JSON shape", async () => {
    const f = ok({
      columns: ["a", "b"],
      rows: [[1, "x"]],
      row_count: 1,
      query_run_id: "q1",
    });
    const rs = await mk(f).query({
      query: "SELECT {p:String}",
      query_params: { p: "x" },
    });
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("https://api.hotdata.dev/v1/query");
    expect(JSON.parse(init.body)).toEqual({
      sql: "SELECT {p:String}",
      dialect: "clickhouse",
      params: { p: "x" },
    });
    expect(init.headers["X-Database-Id"]).toBe("d");
    expect(init.headers.Authorization).toBe("Bearer k");
    const j: any = await rs.json();
    expect(j.data).toEqual([{ a: 1, b: "x" }]);
    expect(j.meta.map((m: any) => m.name)).toEqual(["a", "b"]);
    expect(j.rows).toBe(1);
  });

  it("supports JSONEachRow and JSONCompact", async () => {
    const body = { columns: ["a"], rows: [[1], [2]], row_count: 2 };
    expect(
      await (
        await mk(ok(body)).query({ query: "q", format: "JSONEachRow" })
      ).json(),
    ).toEqual([{ a: 1 }, { a: 2 }]);
    const c: any = await (
      await mk(ok(body)).query({ query: "q", format: "JSONCompact" })
    ).json();
    expect(c.data).toEqual([[1], [2]]);
  });

  it("throws HotdataQueryError with the server message", async () => {
    const f = jest
      .fn()
      .mockResolvedValue({
        ok: false,
        status: 400,
        json: async () => ({ error: { code: "BAD_REQUEST", message: "nope" } }),
      });
    await expect(mk(f).query({ query: "q" })).rejects.toThrow("nope");
    await expect(mk(f).query({ query: "q" })).rejects.toMatchObject({
      cause: expect.any(HotdataQueryError),
    });
  });
});
