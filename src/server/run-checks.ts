import { randomUUID } from 'node:crypto';
import { databaseStartupReason, safeWorkerErrorReason } from '@/appointments/error-reason';
import { sendWorkerRunEmail } from '@/appointments/page-monitor.mjs';
import { checkPortalAppointment } from '@/appointments/portal-checker';
import { claimWorkerTask, enqueueDueChecks, finishWorkerTask } from '@/server/queue';

const MAX_TASKS_PER_RUN = 5;

type ProcessedTask = { taskId: string; status: string; state: string };

export type RunResult =
  | { runId: string; status: 'SUCCESS' | 'ATTENTION'; enqueued: number; remaining: number; processed: ProcessedTask[] }
  | { runId: string; status: 'FAILED'; reason: string };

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

/** One checker run. Used by the Vercel schedule and by `pnpm check:now`. */
export async function runAppointmentChecks({ ignoreInterval = false } = {}): Promise<RunResult> {
  const runId = randomUUID();
  const startedAt = new Date();
  let enqueued = 0;
  let remaining = 0;
  const processed: ProcessedTask[] = [];

  try {
    const queued = await enqueueDueChecks(new Date(), { ignoreInterval });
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
    return { runId, status, enqueued, remaining, processed };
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
    return { runId, status: 'FAILED', reason };
  }
}
