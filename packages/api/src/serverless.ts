/**
 * Serverless-friendly entrypoint for the HyperDX API.
 *
 * This module exposes the existing Express application from `./api-app` as a
 * stateless `(req, res) => Promise<void>` handler suitable for Vercel
 * serverless functions or any other platform that hands off Node.js
 * IncomingMessage / ServerResponse objects.
 *
 * Differences vs `./server.ts`:
 *   - Does NOT call `app.listen()` or set up graceful shutdown — the platform
 *     manages the lifecycle.
 *   - Lazily connects to MongoDB on the first invocation. The connection
 *     promise is cached at module scope so subsequent warm invocations reuse
 *     the same Mongoose connection pool. On failure, the cache is reset so a
 *     transient error does not pin the process to a broken state.
 *   - Optionally strips a URL prefix (default `/api`) from `req.url` before
 *     dispatching, so the catch-all Next.js route `/api/[...all]` lines up
 *     with Express routes mounted at `/me`, `/dashboards`, etc.
 *
 * This file MUST NOT import scheduled task runners (`./tasks/...`) or invoke
 * any code that spawns long-lived timers/intervals — Vercel functions are
 * killed shortly after the response is sent.
 */
import type { IncomingMessage, ServerResponse } from 'http';

// Must stay first: it writes the Mongo CA file before api-app connects.
import './mongoCa';
import { serializeError } from 'serialize-error';

import app from './api-app';
import * as config from './config';
import { createTeam, getAllTeams, isTeamExisting } from './controllers/team';
import { connectDB } from './models';
import User from './models/user';
import { setupTeamDefaults } from './setupDefaults';
import logger from './utils/logger';
import { verifySessionSecret } from './utils/sessionSecret';

// Guard against misconfigured Vercel previews. The serverless entrypoint only
// supports the `api` app type — OPAMP runs as its own long-lived server and
// has no place in a stateless preview function.
if (config.APP_TYPE !== 'api') {
  throw new Error(
    `Serverless API entrypoint requires APP_TYPE=api (received: ${config.APP_TYPE}). OPAMP and other app types are not supported in preview deployments.`,
  );
}

const DEFAULT_STRIP_PREFIX = '/api';

const stripPrefix =
  process.env.HDX_INLINE_API_STRIP_PREFIX ?? DEFAULT_STRIP_PREFIX;

let dbReady: Promise<void> | null = null;

// Single-user hosting: ADMIN_EMAIL/ADMIN_PASSWORD define the login. They are
// re-applied on every start, so the secret stays the source of truth. Without
// them nothing changes.
async function ensureAdminUser(): Promise<void> {
  const email = process.env.ADMIN_EMAIL;
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password) return;
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- passport-local-mongoose methods
    const UserModel = User as any;
    const existing = await UserModel.findOne({ email });
    if (existing) {
      await existing.setPassword(password);
      await existing.save();
    } else if (!(await isTeamExisting())) {
      const user = new UserModel({ email, name: email });
      await UserModel.register(user, password);
      const team = await createTeam({
        name: `${email}'s Team`,
        collectorAuthenticationEnforced: true,
      });
      user.team = team._id;
      await user.save();
    } else {
      logger.warn({ email }, 'ADMIN_EMAIL not found and a team already exists');
    }
  } catch (err) {
    logger.error({ err: serializeError(err) }, 'Ensuring admin user failed');
  }
}

// DEFAULT_CONNECTIONS/DEFAULT_SOURCES normally apply only at registration; this
// also covers a team registered before they were set. It is a no-op once the
// team has connections and sources.
async function seedExistingTeams(): Promise<void> {
  if (!config.DEFAULT_CONNECTIONS && !config.DEFAULT_SOURCES) return;
  try {
    for (const team of await getAllTeams(['_id'])) {
      await setupTeamDefaults(team._id.toString());
    }
  } catch (err) {
    logger.error({ err: serializeError(err) }, 'Seeding team defaults failed');
  }
}

function ensureDb(): Promise<void> {
  if (dbReady == null) {
    dbReady = connectDB()
      .then(ensureAdminUser)
      .then(seedExistingTeams)
      .catch(err => {
      // Reset the cache so the next invocation re-attempts the connection
      // rather than permanently rejecting with a stale error.
      dbReady = null;
      logger.error(
        { err: serializeError(err) },
        'Serverless API failed to connect to MongoDB',
      );
      throw err;
    });
  }
  return dbReady;
}

function rewriteUrl(req: IncomingMessage): void {
  if (!stripPrefix || !req.url) return;
  if (req.url === stripPrefix) {
    req.url = '/';
    return;
  }
  if (req.url.startsWith(`${stripPrefix}/`)) {
    req.url = req.url.slice(stripPrefix.length);
  }
}

export async function serverlessHandler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  verifySessionSecret();
  try {
    await ensureDb();
  } catch {
    if (!res.headersSent) {
      res.statusCode = 503;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'Database unavailable' }));
    }
    return;
  }
  rewriteUrl(req);
  // Delegate to the Express application. Express itself handles errors via
  // the error-handling middleware registered in api-app.ts.
  return app(req, res);
}

export default serverlessHandler;
