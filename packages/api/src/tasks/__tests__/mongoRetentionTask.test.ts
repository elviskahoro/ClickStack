const mockConnectDB = jest.fn().mockResolvedValue(undefined);
const mockClose = jest.fn().mockResolvedValue(undefined);
jest.mock('@/models', () => ({
  connectDB: (...args: unknown[]) => mockConnectDB(...args),
  mongooseConnection: { close: () => mockClose() },
}));
const mockDeleteMany = jest.fn().mockResolvedValue({ deletedCount: 2 });
jest.mock('@/models/teamInvite', () => ({
  __esModule: true,
  default: { deleteMany: (...a: unknown[]) => mockDeleteMany(...a) },
}));
jest.mock('@/models/alertHistory', () => ({
  __esModule: true,
  default: { deleteMany: (...a: unknown[]) => mockDeleteMany(...a) },
}));

import MongoRetentionTask from '@/tasks/mongoRetention';
import { TaskName } from '@/tasks/types';

describe('MongoRetentionTask', () => {
  it('opens its own connection without syncing indexes, deletes, then closes', async () => {
    const task = new MongoRetentionTask({ taskName: TaskName.MONGO_RETENTION });

    await task.execute();
    await task.asyncDispose();

    expect(mockConnectDB).toHaveBeenCalledWith({ autoIndex: false });
    expect(mockConnectDB.mock.invocationCallOrder[0]).toBeLessThan(
      mockDeleteMany.mock.invocationCallOrder[0],
    );
    expect(mockDeleteMany).toHaveBeenCalledTimes(2);
    expect(mockClose).toHaveBeenCalledTimes(1);
  });
});
