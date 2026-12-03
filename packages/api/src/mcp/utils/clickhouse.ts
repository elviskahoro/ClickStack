import type {
  BaseClickhouseClient,
  ClickhouseClientOptions,
} from '@hyperdx/common-utils/dist/clickhouse';

import { createClickhouseClient } from '@/clickhouse';
import type { McpContext } from '@/mcp/tools/types';
import { getMcpConnection } from '@/mcp/utils/connections';

export class McpConnectionNotFoundError extends Error {
  constructor(readonly connectionId: string) {
    super(`Connection not found: ${connectionId}`);
    this.name = 'McpConnectionNotFoundError';
  }
}

/**
 * Builds the ClickHouse client for a connection owned by the calling team.
 * All MCP tools must obtain ClickHouse clients through this function.
 *
 * @throws McpConnectionNotFoundError when the team has no such connection.
 */
export async function getMcpClickhouseClient(
  context: McpContext,
  connectionId: string,
  options?: Pick<ClickhouseClientOptions, 'requestTimeout'>,
): Promise<BaseClickhouseClient> {
  const connection = await getMcpConnection(context, connectionId, {
    selectPassword: true,
  });
  if (!connection) {
    throw new McpConnectionNotFoundError(connectionId);
  }
  return createClickhouseClient(connection, options);
}
