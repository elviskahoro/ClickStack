import { Types } from 'mongoose';

import { getServer } from '@/fixtures';
import AlertHistory from '@/models/alertHistory';
import TeamInvite from '@/models/teamInvite';
import { ALERT_HISTORY_TTL_MS, TEAM_INVITE_TTL_MS } from '@/models/ttl';
import { deleteExpiredDocuments } from '@/tasks/mongoRetention';

describe('mongo-retention task', () => {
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

  const day = 24 * 60 * 60 * 1000;

  it('removes team invites and alert history older than their TTL, keeps newer ones', async () => {
    const now = Date.now();
    // Insert raw so the createdAt we pass is stored as is.
    await TeamInvite.collection.insertMany([
      {
        teamId: new Types.ObjectId(),
        email: 'old@example.com',
        name: 'old',
        token: 'old',
        createdAt: new Date(now - TEAM_INVITE_TTL_MS - day),
      },
      {
        teamId: new Types.ObjectId(),
        email: 'new@example.com',
        name: 'new',
        token: 'new',
        createdAt: new Date(now - day),
      },
    ]);
    await AlertHistory.collection.insertMany([
      {
        alert: new Types.ObjectId(),
        createdAt: new Date(now - ALERT_HISTORY_TTL_MS - day),
      },
      { alert: new Types.ObjectId(), createdAt: new Date(now - day) },
    ]);

    const deleted = await deleteExpiredDocuments(now);

    expect(deleted).toEqual({ teamInvites: 1, alertHistories: 1 });
    expect((await TeamInvite.find({}).lean()).map(i => i.email)).toEqual([
      'new@example.com',
    ]);
    expect(await AlertHistory.countDocuments({})).toBe(1);
  });
});
