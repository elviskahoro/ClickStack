import { connectDB, mongooseConnection } from '@/models';
import AlertHistory from '@/models/alertHistory';
import TeamInvite from '@/models/teamInvite';
import { ALERT_HISTORY_TTL_MS, TEAM_INVITE_TTL_MS } from '@/models/ttl';
import { HdxTask, MongoRetentionTaskArgs } from '@/tasks/types';
import logger from '@/utils/logger';

/**
 * Expires documents that a TTL index would remove. Needed on MongoDB-compatible
 * servers without TTL indexes (MONGO_TTL_INDEXES=false). Harmless, and a
 * no-op in effect, where TTL indexes already do the work.
 */
export async function deleteExpiredDocuments(now = Date.now()) {
  const [invites, history] = await Promise.all([
    TeamInvite.deleteMany({
      createdAt: { $lt: new Date(now - TEAM_INVITE_TTL_MS) },
    }),
    AlertHistory.deleteMany({
      createdAt: { $lt: new Date(now - ALERT_HISTORY_TTL_MS) },
    }),
  ]);
  return {
    teamInvites: invites.deletedCount,
    alertHistories: history.deletedCount,
  };
}

export default class MongoRetentionTask implements HdxTask {
  constructor(private args: MongoRetentionTaskArgs) {}

  async execute(): Promise<void> {
    // Tasks run in their own process, so open the connection here. Skip index
    // syncing: this task must not (re)create indexes.
    await connectDB({ autoIndex: false });
    const deleted = await deleteExpiredDocuments();
    logger.info(deleted, 'mongo-retention removed expired documents');
  }

  name(): string {
    return this.args.taskName;
  }

  async asyncDispose(): Promise<void> {
    await mongooseConnection.close();
  }
}
