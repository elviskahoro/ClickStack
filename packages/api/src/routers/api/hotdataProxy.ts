import { HotdataClient } from '@hyperdx/common-utils/dist/clickhouse/hotdata';
import express from 'express';
import { z } from 'zod/v3';
import { validateRequest } from 'zod-express-middleware';

import { createClickhouseClient } from '@/clickhouse';
import { getConnectionById } from '@/controllers/connection';
import { getNonNullUserWithTeam } from '@/middleware/auth';
import { validateRequestHeaders } from '@/middleware/validation';
import { Api400Error, Api404Error } from '@/utils/errors';
import { objectIdSchema } from '@/utils/zod';

const router = express.Router();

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
