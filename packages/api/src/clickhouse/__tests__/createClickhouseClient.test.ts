import { HotdataClient } from '@hyperdx/common-utils/dist/clickhouse/hotdata';

import { ClickhouseClient, createClickhouseClient } from '@/clickhouse';

describe('createClickhouseClient', () => {
  it('returns a ClickhouseClient by default', () => {
    const client = createClickhouseClient({
      host: 'http://localhost:8123',
      username: 'default',
      password: '',
    });
    expect(client).toBeInstanceOf(ClickhouseClient);
  });

  it('returns a HotdataClient for hotdata connections', () => {
    const client = createClickhouseClient({
      host: 'https://api.hotdata.dev/v1',
      password: 'key',
      backend: 'hotdata',
      hotdataWorkspaceId: 'w',
      hotdataDatabaseId: 'd',
    });
    expect(client).toBeInstanceOf(HotdataClient);
  });

  it('rejects hotdata connections without workspace and database ids', () => {
    expect(() =>
      createClickhouseClient({
        host: 'https://api.hotdata.dev/v1',
        password: 'key',
        backend: 'hotdata',
      }),
    ).toThrow(/hotdataWorkspaceId and hotdataDatabaseId/);
  });
});
