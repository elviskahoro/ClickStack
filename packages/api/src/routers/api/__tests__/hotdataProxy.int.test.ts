import { Types } from 'mongoose';

import { getLoggedInAgent, getServer } from '@/fixtures';
import Connection from '@/models/connection';

const mockFetch = jest.mocked(global.fetch);

const hotdataResponse = (body: object, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const firstFetchCall = () => {
  const call = mockFetch.mock.calls.at(0);
  if (!call) throw new Error('fetch was not called');
  const init: RequestInit = call[1] ?? {};
  return {
    url: String(call[0]),
    headers: new Headers(init.headers),
    body: JSON.parse(String(init.body)),
  };
};

describe('hotdata-proxy router', () => {
  const server = getServer();

  beforeAll(async () => {
    await server.start();
  });

  afterEach(async () => {
    await server.clearDBs();
    mockFetch.mockReset();
  });

  afterAll(async () => {
    await server.stop();
  });

  const createHotdataConnection = (team: Types.ObjectId) =>
    Connection.create({
      team,
      name: 'Hotdata',
      host: 'https://api.hotdata.test/v1',
      username: '',
      password: 'hd-secret-key',
      backend: 'hotdata',
      hotdataWorkspaceId: 'ws-1',
      hotdataDatabaseId: 'db-1',
    });

  it('runs the query on Hotdata server-side and returns its raw response', async () => {
    const { agent, team } = await getLoggedInAgent(server);
    const connection = await createHotdataConnection(team._id);
    mockFetch.mockResolvedValueOnce(
      hotdataResponse({ columns: ['n'], rows: [[3]], row_count: 1 }),
    );

    const res = await agent
      .post('/hotdata-proxy')
      .set('x-hyperdx-connection-id', connection.id)
      .send({ query: 'SELECT {x:UInt8} AS n', query_params: { x: 3 } })
      .expect(200);

    expect(res.body).toEqual({ columns: ['n'], rows: [[3]], row_count: 1 });
    const { url, headers } = firstFetchCall();
    expect(url).toBe('https://api.hotdata.test/v1/query');
    expect(headers.get('Authorization')).toBe('Bearer hd-secret-key');
    expect(headers.get('X-Workspace-Id')).toBe('ws-1');
    expect(headers.get('X-Database-Id')).toBe('db-1');
    expect(firstFetchCall().body).toMatchObject({
      sql: 'SELECT {x:UInt8} AS n',
      dialect: 'clickhouse',
      params: { x: 3 },
    });
    // The key must never reach the browser.
    expect(JSON.stringify(res.body)).not.toContain('hd-secret-key');
  });

  it("returns 404 for another team's connection", async () => {
    const { agent } = await getLoggedInAgent(server);
    const other = await createHotdataConnection(new Types.ObjectId());

    await agent
      .post('/hotdata-proxy')
      .set('x-hyperdx-connection-id', other.id)
      .send({ query: 'SELECT 1' })
      .expect(404);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('returns 400 for a ClickHouse connection', async () => {
    const { agent, team } = await getLoggedInAgent(server);
    const ch = await Connection.create({
      team: team._id,
      name: 'CH',
      host: 'http://localhost:8123',
      username: 'default',
      password: '',
    });

    await agent
      .post('/hotdata-proxy')
      .set('x-hyperdx-connection-id', ch.id)
      .send({ query: 'SELECT 1' })
      .expect(400);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  describe('POST /hotdata-proxy/test', () => {
    const body = {
      host: 'https://api.hotdata.test/v1',
      password: 'hd-secret-key',
      hotdataWorkspaceId: 'ws-1',
      hotdataDatabaseId: 'db-1',
    };

    it('reports success when Hotdata answers SELECT 1', async () => {
      const { agent } = await getLoggedInAgent(server);
      mockFetch.mockResolvedValueOnce(
        hotdataResponse({ columns: ['1'], rows: [[1]], row_count: 1 }),
      );

      const res = await agent
        .post('/hotdata-proxy/test')
        .send(body)
        .expect(200);

      expect(res.body).toEqual({ success: true });
      expect(firstFetchCall().body.sql).toBe('SELECT 1');
    });

    it('fails without echoing the upstream response or the key', async () => {
      const { agent } = await getLoggedInAgent(server);
      mockFetch.mockResolvedValueOnce(
        hotdataResponse(
          { error: { message: 'secret detail hd-secret-key' } },
          401,
        ),
      );

      const res = await agent
        .post('/hotdata-proxy/test')
        .send(body)
        .expect(500);

      expect(res.body.success).toBe(false);
      expect(JSON.stringify(res.body)).not.toContain('hd-secret-key');
      expect(JSON.stringify(res.body)).not.toContain('secret detail');
    });

    it('rejects private hosts and non-http protocols without calling out', async () => {
      const { agent } = await getLoggedInAgent(server);
      await agent
        .post('/hotdata-proxy/test')
        .send({ ...body, host: 'http://169.254.169.254/v1' })
        .expect(400);
      await agent
        .post('/hotdata-proxy/test')
        .send({ ...body, host: 'ftp://example.com/v1' })
        .expect(400);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('requires the key and ids', async () => {
      const { agent } = await getLoggedInAgent(server);
      await agent
        .post('/hotdata-proxy/test')
        .send({ host: body.host, password: '' })
        .expect(400);
    });
  });

  it('rejects requests without a connection id header', async () => {
    const { agent } = await getLoggedInAgent(server);
    await agent.post('/hotdata-proxy').send({ query: 'SELECT 1' }).expect(400);
  });

  it('surfaces Hotdata query errors as a failed request', async () => {
    const { agent, team } = await getLoggedInAgent(server);
    const connection = await createHotdataConnection(team._id);
    mockFetch.mockResolvedValueOnce(
      hotdataResponse(
        { error: { code: 'BAD_REQUEST', message: 'no such table' } },
        400,
      ),
    );

    const res = await agent
      .post('/hotdata-proxy')
      .set('x-hyperdx-connection-id', connection.id)
      .send({ query: 'SELECT * FROM nope' });

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.body)).not.toContain('hd-secret-key');
  });
});

describe('connections router with a Hotdata backend', () => {
  const server = getServer();

  beforeAll(async () => {
    await server.start();
  });

  afterEach(async () => {
    await server.clearDBs();
  });

  afterAll(async () => {
    await server.stop();
  });

  it('persists backend and Hotdata ids through POST /connections', async () => {
    const { agent } = await getLoggedInAgent(server);

    const created = await agent
      .post('/connections')
      .send({
        name: 'Hotdata',
        host: 'https://api.hotdata.dev/v1',
        username: '',
        password: 'key',
        backend: 'hotdata',
        hotdataWorkspaceId: 'ws-1',
        hotdataDatabaseId: 'db-1',
      })
      .expect(200);

    const list = await agent.get('/connections').expect(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0]).toMatchObject({
      id: created.body.id,
      backend: 'hotdata',
      hotdataWorkspaceId: 'ws-1',
      hotdataDatabaseId: 'db-1',
    });
    // The password is never returned.
    expect(list.body[0].password).toBeUndefined();
  });
});
