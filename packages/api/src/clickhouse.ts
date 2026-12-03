import type {
  BaseClickhouseClient as AbstractClickhouseClient,
  ClickhouseClientOptions,
  Logger as ClickhouseLogger,
} from '@hyperdx/common-utils/dist/clickhouse';
import { HotdataClient } from '@hyperdx/common-utils/dist/clickhouse/hotdata';
import { ClickhouseClient as BaseClickhouseClient } from '@hyperdx/common-utils/dist/clickhouse/node';

import logger from '@/utils/logger';

const customLogger: ClickhouseLogger = {
  trace: ({ module, message, args }) =>
    logger.trace({ ...args, module }, message),
  debug: ({ module, message, args }) =>
    logger.debug({ ...args, module }, message),
  info: ({ module, message, args }) =>
    logger.info({ ...args, module }, message),
  warn: ({ module, message, args, err }) =>
    logger.warn({ ...args, module, err }, message),
  error: ({ module, message, args, err }) =>
    logger.error({ ...args, module, err }, message),
};

export class ClickhouseClient extends BaseClickhouseClient {
  constructor(options: ClickhouseClientOptions) {
    super({ ...options, customLogger: options.customLogger ?? customLogger });
  }
}

export type ConnectionClientFields = {
  host: string;
  username?: string;
  password?: string;
  backend?: 'clickhouse' | 'hotdata';
  hotdataWorkspaceId?: string;
  hotdataDatabaseId?: string;
};

/**
 * Builds the query client for a connection: a HotdataClient for `hotdata`
 * connections, otherwise a ClickhouseClient. Callers that only run
 * ClickHouse-specific SQL (PromQL) must keep constructing ClickhouseClient.
 */
export function createClickhouseClient(
  connection: ConnectionClientFields,
  options: Omit<ClickhouseClientOptions, 'host' | 'username' | 'password'> = {},
): AbstractClickhouseClient {
  if (connection.backend === 'hotdata') {
    if (!connection.hotdataWorkspaceId || !connection.hotdataDatabaseId) {
      throw new Error(
        'Hotdata connections need hotdataWorkspaceId and hotdataDatabaseId',
      );
    }
    return new HotdataClient({
      ...options,
      customLogger: options.customLogger ?? customLogger,
      apiUrl: connection.host || undefined,
      apiKey: connection.password,
      workspaceId: connection.hotdataWorkspaceId,
      databaseId: connection.hotdataDatabaseId,
    });
  }
  return new ClickhouseClient({
    ...options,
    host: connection.host,
    username: connection.username,
    password: connection.password,
  });
}
