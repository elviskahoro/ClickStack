import { MONGO_TTL_INDEXES } from '@/config';

/** Documents older than this are removed (by a TTL index, or by the
 *  mongo-retention task when the server has no TTL indexes). */
export const TEAM_INVITE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const ALERT_HISTORY_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** Index options that make the database expire documents, or none when the
 *  server cannot (MONGO_TTL_INDEXES=false). */
export const ttlIndexOptions = (ttlMs: number) =>
  MONGO_TTL_INDEXES ? { expireAfterSeconds: ttlMs / 1000 } : {};
