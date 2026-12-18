import { Metadata, MetadataCache } from '../../core/metadata';
import { ChartConfigWithOptDateRange } from '../../types';
import { HotdataClient } from '../hotdata';

const live = process.env.HOTDATA_LIVE ? describe : describe.skip;
live('HotdataClient live', () => {
  const client = new HotdataClient({
    apiKey: process.env.HOTDATA_API_KEY!,
    workspaceId: process.env.HOTDATA_WORKSPACE!,
    databaseId: process.env.HOTDATA_DATABASE!,
  });
  it('runs a rendered ClickStack chart config', async () => {
    const metadata = new Metadata(client, new MetadataCache());
    const r = await client.queryChartConfig({
      config: {
        select: [{ aggFn: 'count', valueExpression: '' }],
        from: { databaseName: 'default', tableName: 'otel_logs' },
        where: '',
        connection: 'c',
        timestampValueExpression: 'Timestamp',
        dateRange: [
          new Date('2026-12-03T00:00:00Z'),
          new Date('2026-12-04T00:00:00Z'),
        ],
        granularity: '1 hour',
        groupBy: 'ServiceName',
      } as ChartConfigWithOptDateRange,
      metadata,
      querySettings: undefined,
    });
    console.log(JSON.stringify(r).slice(0, 600));
    expect(r.data.length).toBeGreaterThan(0);
  });
  it('metadata: getColumns', async () => {
    const metadata = new Metadata(client, new MetadataCache());
    const cols = await metadata.getColumns({
      databaseName: 'default',
      tableName: 'otel_logs',
      connectionId: 'c',
    });
    console.log(JSON.stringify(cols).slice(0, 300));
    expect(cols.length).toBeGreaterThan(5);
  });
});
