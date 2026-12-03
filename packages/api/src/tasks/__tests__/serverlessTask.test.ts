jest.mock('@/models', () => ({
  connectDB: jest.fn().mockResolvedValue(undefined),
  mongooseConnection: { close: jest.fn().mockResolvedValue(undefined) },
}));
const mockExecute = jest.fn().mockResolvedValue(undefined);
const mockDispose = jest.fn().mockResolvedValue(undefined);
jest.mock('@/tasks/checkAlerts', () => ({
  __esModule: true,
  default: class {
    execute = mockExecute;
    asyncDispose = mockDispose;
    name() {
      return 'check-alerts';
    }
  },
}));

import { connectDB } from '@/models';
import { isServerlessTask, runServerlessTask } from '../../serverlessTask';

describe('serverlessTask', () => {
  it('only allows the tasks that make sense one-shot', () => {
    expect(isServerlessTask('check-alerts')).toBe(true);
    expect(isServerlessTask('mongo-retention')).toBe(true);
    expect(isServerlessTask('provision-dashboards')).toBe(false);
    expect(isServerlessTask('ping-pong')).toBe(false);
  });

  it('connects without index syncing, runs once and always disposes', async () => {
    mockExecute.mockRejectedValueOnce(new Error('boom'));
    await expect(runServerlessTask('check-alerts')).rejects.toThrow('boom');
    expect(connectDB).toHaveBeenCalledWith({ autoIndex: false });
    expect(mockDispose).toHaveBeenCalledTimes(1);

    const ok = await runServerlessTask('check-alerts');
    expect(ok.task).toBe('check-alerts');
    expect(mockExecute).toHaveBeenCalledTimes(2);
  });
});
