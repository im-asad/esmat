import { WorkerTaskStatus } from '@prisma/client';
import { db } from '@/server/db';

const CHECK_INTERVAL_MS = 10 * 60 * 1000;
const BATCH_SIZE = 5;

export async function enqueueDueChecks(now = new Date(), { ignoreInterval = false } = {}) {
  // Manual runs check active requests now; scheduled runs wait until each one is due.
  const due = ignoreInterval ? {} : { nextCheckAt: { lte: now } };
  const dueRequests = await db.appointmentRequest.findMany({
    where: {
      status: 'ACTIVE',
      ...due,
      workerTasks: { none: { status: { in: [WorkerTaskStatus.QUEUED, WorkerTaskStatus.RETRY, WorkerTaskStatus.RUNNING] } } },
    },
    select: { id: true, nextCheckAt: true },
    orderBy: { nextCheckAt: 'asc' },
    take: BATCH_SIZE,
  });

  let enqueued = 0;
  for (const request of dueRequests) {
    const nextCheckAt = new Date(now.getTime() + CHECK_INTERVAL_MS);
    const created = await db.$transaction(async (tx) => {
      const claimed = await tx.appointmentRequest.updateMany({
        where: {
          id: request.id,
          status: 'ACTIVE',
          nextCheckAt: request.nextCheckAt,
        },
        data: { nextCheckAt },
      });
      if (claimed.count !== 1) return false;
      await tx.workerTask.create({ data: { requestId: request.id } });
      return true;
    });
    if (created) enqueued += 1;
  }

  const remaining = await db.appointmentRequest.count({
    where: {
      status: 'ACTIVE',
      ...due,
      workerTasks: { none: { status: { in: [WorkerTaskStatus.QUEUED, WorkerTaskStatus.RETRY, WorkerTaskStatus.RUNNING] } } },
    },
  });
  return { enqueued, remaining };
}

export async function claimWorkerTask(now = new Date()) {
  return db.$transaction(async (tx) => {
    const candidates = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "WorkerTask"
      WHERE (("status" IN ('QUEUED', 'RETRY') AND "availableAt" <= ${now})
        OR ("status" = 'RUNNING' AND "leaseUntil" < ${now}))
      ORDER BY "availableAt" ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    `;
    if (candidates.length === 0) return null;
    const task = await tx.workerTask.update({
      where: { id: candidates[0].id },
      data: {
        status: WorkerTaskStatus.RUNNING,
        startedAt: now,
        leaseUntil: new Date(now.getTime() + 5 * 60 * 1000),
        attempts: { increment: 1 },
      },
      include: { request: true },
    });
    return task;
  });
}

export async function finishWorkerTask(id: string, outcome: 'SUCCEEDED' | 'RETRY' | 'NEEDS_REVIEW', errorCode?: string) {
  await db.workerTask.update({
    where: { id },
    data: {
      status: outcome,
      finishedAt: new Date(),
      leaseUntil: null,
      errorCode: errorCode?.slice(0, 100) ?? null,
      availableAt: outcome === 'RETRY' ? new Date(Date.now() + 60_000) : undefined,
    },
  });
}
