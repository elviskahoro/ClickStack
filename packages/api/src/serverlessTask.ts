/**
 * Runs one scheduled task to completion inside a serverless function.
 *
 * `tasks/index.ts` is a process entrypoint (it parses argv and starts a cron
 * loop on import), so it cannot be imported by a function. This is the
 * one-shot equivalent, driven by Vercel Cron through the app's
 * `pages/api/cron/[task].ts`. Like `RUN_SCHEDULED_TASKS_EXTERNALLY=true`, the
 * platform owns the schedule and each invocation runs the task once.
 */
import './mongoCa';

import { connectDB } from './models';
import CheckAlertTask from './tasks/checkAlerts';
import MongoRetentionTask from './tasks/mongoRetention';
import { asTaskArgs, HdxTask, TaskName } from './tasks/types';
import logger from './utils/logger';

const SERVERLESS_TASKS = [
  TaskName.CHECK_ALERTS,
  TaskName.MONGO_RETENTION,
] as const;

export type ServerlessTaskName = (typeof SERVERLESS_TASKS)[number];

export function isServerlessTask(name: string): name is ServerlessTaskName {
  return (SERVERLESS_TASKS as readonly string[]).includes(name);
}

function createTask(name: ServerlessTaskName): HdxTask {
  const args = asTaskArgs({ _: [name] });
  switch (args.taskName) {
    case TaskName.CHECK_ALERTS:
      return new CheckAlertTask(args);
    case TaskName.MONGO_RETENTION:
      return new MongoRetentionTask(args);
    default:
      throw new Error(`Task ${args.taskName} is not available serverlessly`);
  }
}

export async function runServerlessTask(
  name: ServerlessTaskName,
): Promise<{ task: string; durationMs: number }> {
  const startedAt = Date.now();
  const task = createTask(name);
  // Skip index syncing: a task must not (re)create indexes.
  await connectDB({ autoIndex: false });
  try {
    logger.info(`${task.name()} started (serverless)`);
    await task.execute();
  } finally {
    await task.asyncDispose();
  }
  const durationMs = Date.now() - startedAt;
  logger.info(`${task.name()} finished in ${durationMs} ms (serverless)`);
  return { task: task.name(), durationMs };
}

/** @public Loaded dynamically by the app's cron route (CJS interop fallback). */
export default runServerlessTask;
