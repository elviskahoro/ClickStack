import { NextApiRequest, NextApiResponse } from 'next';
import { timingSafeEqual } from 'crypto';

import { loadInlineApi } from '@/inlineApi';

// Runs one scheduled API task per request, for platforms with no always-on
// process (Vercel Cron). Vercel sends `Authorization: Bearer $CRON_SECRET`.
// Only meaningful with the inlined API (`HDX_PREVIEW_INLINE_API=true`).
// A full alert evaluation can take minutes.
export const config = { maxDuration: 300 };

const TASKS = ['check-alerts', 'mongo-retention'];

function authorized(header: string | undefined): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || !header) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(header);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (!authorized(req.headers.authorization)) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  const task = String(req.query.task);
  if (!TASKS.includes(task)) {
    res.status(404).json({ error: 'unknown task' });
    return;
  }
  if (process.env.HDX_PREVIEW_INLINE_API !== 'true') {
    res.status(503).json({ error: 'inline API is not enabled' });
    return;
  }
  try {
    const mod = await loadInlineApi('serverlessTask');
    const result = await (mod.runServerlessTask ?? mod.default)(
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- task is checked against the supported task names just above, but the check is not a type guard
      task as 'check-alerts',
    );
    res.status(200).json({ ok: true, ...result });
  } catch (e) {
    console.error(`cron task ${task} failed`, e);
    res.status(500).json({ ok: false, error: 'task failed' });
  }
}
