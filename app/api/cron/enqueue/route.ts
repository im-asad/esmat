import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { checkPortalAppointment } from '@/appointments/portal-checker';
import { claimWorkerTask, enqueueDueChecks, finishWorkerTask } from '@/server/queue';
import { sendWorkerRunEmail } from '@/appointments/page-monitor.mjs';
import { databaseStartupReason, safeWorkerErrorReason } from '@/appointments/error-reason';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const MAX_TASKS_PER_RUN = 5;

function safeFailureReason(error: unknown) {
  const code = typeof error === 'object' && error !== null
    ? String((error as { code?: unknown; errorCode?: unknown }).code ?? (error as { errorCode?: unknown }).errorCode ?? '')
    : '';
  const message = error instanceof Error ? error.message : '';
  const startupReason = databaseStartupReason(error);
  if (startupReason) return startupReason;
  if (code === 'P1001') return 'DATABASE_UNREACHABLE';
  if (code === 'P1002') return 'DATABASE_TIMEOUT';
  if (code === 'P1003') return 'DATABASE_NOT_FOUND';
  if (code === 'P2021' || code === 'P2022') return 'DATABASE_SCHEMA_MISMATCH';
  if (/DATA_ENCRYPTION_KEY|authenticate data|authentication tag/i.test(message)) return 'ENCRYPTION_KEY_INVALID';
  if (/SMTP_|ADMIN_EMAILS|MAIL_FROM|required for email/i.test(message)) return 'MAIL_CONFIGURATION_INVALID';
  return error instanceof Error ? error.name : 'UNKNOWN_ERROR';
}

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  }

  const runId = randomUUID();
  const startedAt = new Date();
  let enqueued = 0;
  let remaining = 0;
  const processed: Array<{ taskId: string; status: string; state: string }> = [];

  try {
    const queued = await enqueueDueChecks();
    enqueued = queued.enqueued;
    remaining = queued.remaining;
    for (let index = 0; index < MAX_TASKS_PER_RUN; index += 1) {
      const task = await claimWorkerTask();
      if (!task) break;
      try {
        const result = await checkPortalAppointment(task.request);
        await finishWorkerTask(task.id, result.status, result.state);
        processed.push({ taskId: task.id, status: result.status, state: result.state });
      } catch (error) {
        const reason = safeWorkerErrorReason(error, 'worker-task-wrapper');
        console.error('[appointment-checker] task processing failed', { taskId: task.id, reason });
        await finishWorkerTask(task.id, 'NEEDS_REVIEW', reason);
        processed.push({ taskId: task.id, status: 'NEEDS_REVIEW', state: reason });
      }
    }

    const finishedAt = new Date();
    const status = processed.some((item) => item.status !== 'SUCCEEDED') ? 'ATTENTION' : 'SUCCESS';
    await sendWorkerRunEmail({ runId, status, startedAt, finishedAt, enqueued, remaining, outcomes: processed });
    return NextResponse.json({ runId, status, enqueued, remaining, processed }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const finishedAt = new Date();
    const reason = safeFailureReason(error);
    console.error('[appointment-checker] run failed', { runId, reason });
    try {
      await sendWorkerRunEmail({ runId, status: 'FAILED', startedAt, finishedAt, enqueued, remaining, outcomes: processed, reason });
    } catch (emailError) {
      console.error('[appointment-checker] failure email could not be sent', {
        runId,
        errorName: emailError instanceof Error ? emailError.name : 'UnknownError',
      });
    }
    return NextResponse.json({ runId, status: 'FAILED', reason }, { status: 500, headers: { 'Cache-Control': 'no-store' } });
  }
}
