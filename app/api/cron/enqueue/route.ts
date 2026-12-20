import { NextResponse } from 'next/server';
import { checkPortalAppointment } from '@/appointments/portal-checker';
import { claimWorkerTask, enqueueDueChecks, finishWorkerTask } from '@/server/queue';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const MAX_TASKS_PER_RUN = 5;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  }

  const queued = await enqueueDueChecks();
  const processed: Array<{ taskId: string; status: string; state: string }> = [];

  for (let index = 0; index < MAX_TASKS_PER_RUN; index += 1) {
    const task = await claimWorkerTask();
    if (!task) break;
    try {
      const result = await checkPortalAppointment(task.request);
      await finishWorkerTask(task.id, result.status, result.state);
      processed.push({ taskId: task.id, status: result.status, state: result.state });
    } catch {
      await finishWorkerTask(task.id, 'NEEDS_REVIEW', 'PORTAL_CHECK_FAILED');
      processed.push({ taskId: task.id, status: 'NEEDS_REVIEW', state: 'portal-check-failed' });
    }
  }

  return NextResponse.json({ ...queued, processed }, { headers: { 'Cache-Control': 'no-store' } });
}
