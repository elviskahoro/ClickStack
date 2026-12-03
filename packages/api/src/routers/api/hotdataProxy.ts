import { performance } from 'perf_hooks';
import { HotdataClient } from '@hyperdx/common-utils/dist/clickhouse/hotdata';
import express from 'express';
import { z } from 'zod/v3';
import { validateRequest } from 'zod-express-middleware';

import { createClickhouseClient } from '@/clickhouse';
import { getConnectionById } from '@/controllers/connection';
import { getNonNullUserWithTeam } from '@/middleware/auth';
import { validateRequestHeaders } from '@/middleware/validation';
import { Api400Error, Api404Error } from '@/utils/errors';
import { recordOperationOutcome } from '@/utils/instrumentation';
import { IPV6_BRACKET_RE, isPrivateIp } from '@/utils/validators';
import { objectIdSchema } from '@/utils/zod';

// The connection test swallows its errors (returning JSON), so it reports its
// own SLI like the ClickHouse test. See agent_docs/observability.md.
const CONNECTION_TEST_OPERATION = 'hotdata_proxy.connection_test';

const router = express.Router();

/**
 * Checks Hotdata credentials before a connection is saved. Mirrors the
 * ClickHouse connection test: http(s) only, no private hosts, errors never echo
 * the server's response.
 */
router.post(
  '/test',
  validateRequest({
    body: z.object({
      host: z.string().url(),
      password: z.string().min(1),
      hotdataWorkspaceId: z.string().min(1),
      hotdataDatabaseId: z.string().min(1),
    }),
  }),
  async (req, res) => {
    const { host, password, hotdataWorkspaceId, hotdataDatabaseId } = req.body;
    const parsed = new URL(host);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return res
        .status(400)
        .json({ success: false, error: 'Invalid protocol' });
    }
    if (isPrivateIp(parsed.hostname.replace(IPV6_BRACKET_RE, ''))) {
      return res.status(400).json({ success: false, error: 'Invalid host' });
    }
    const startedAt = performance.now();
    try {
      const client = createClickhouseClient({
        host,
        password,
        backend: 'hotdata',
        hotdataWorkspaceId,
        hotdataDatabaseId,
      });
      if (!(client instanceof HotdataClient)) throw new Error('not hotdata');
      await client.queryRaw({
        query: 'SELECT 1',
        abort_signal: AbortSignal.timeout(10_000),
      });
      recordOperationOutcome({
        operation: CONNECTION_TEST_OPERATION,
        outcome: 'success',
        durationMs: performance.now() - startedAt,
      });
      return res.json({ success: true });
    } catch {
      recordOperationOutcome({
        operation: CONNECTION_TEST_OPERATION,
        outcome: 'error',
        durationMs: performance.now() - startedAt,
      });
      return res.status(500).json({
        success: false,
        error:
          'Unable to query Hotdata, please check the API URL, key, workspace and database ids and try again.',
      });
    }
  },
);

/**
 * Query proxy for Hotdata connections. The browser cannot hold the Hotdata API
 * key, so it posts ClickHouse SQL here with the connection id; the server runs
 * it through HotdataClient and returns Hotdata's raw response.
 */
router.post(
  '/',
  validateRequestHeaders(
    z.object({ 'x-hyperdx-connection-id': objectIdSchema }),
  ),
  validateRequest({
    body: z.object({
      query: z.string().min(1),
      query_params: z.record(z.any()).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const { teamId } = getNonNullUserWithTeam(req);
      const connectionId = String(req.headers['x-hyperdx-connection-id']);
      const connection = await getConnectionById(
        teamId.toString(),
        connectionId,
        true,
      );
      if (!connection) throw new Api404Error('Connection not found');
      if (connection.backend !== 'hotdata') {
        throw new Api400Error('Connection is not a Hotdata connection');
      }

      const abort = new AbortController();
      res.on('close', () => {
        if (!res.writableFinished) abort.abort();
      });
      const client = createClickhouseClient(connection);
      if (!(client instanceof HotdataClient)) {
        throw new Api400Error('Connection is not a Hotdata connection');
      }
      const result = await client.queryRaw({
        query: req.body.query,
        query_params: req.body.query_params,
        abort_signal: abort.signal,
      });
      res.json(result);
    } catch (e) {
      next(e);
    }
  },
);

export default router;
