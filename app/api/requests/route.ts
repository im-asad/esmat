import { NextResponse } from 'next/server';
import { RequestStatus } from '@prisma/client';
import { decrypt, encrypt } from '@/server/crypto';
import { db } from '@/server/db';
import { isAdmin } from '@/server/session';

export const runtime = 'nodejs';

async function organization() {
  return db.organization.upsert({
    where: { key: 'default' },
    update: {},
    create: { key: 'default', name: process.env.ORGANIZATION_NAME || 'Admin workspace' },
  });
}

export async function GET() {
  if (!(await isAdmin())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  const org = await organization();
  const requests = await db.appointmentRequest.findMany({
    where: { organizationId: org.id },
    orderBy: { createdAt: 'desc' },
    take: 500,
    include: {
      observations: { orderBy: { observedAt: 'desc' }, take: 1 },
      workerTasks: { orderBy: { createdAt: 'desc' }, take: 1 },
    },
  });
  return NextResponse.json({ requests: requests.map((r) => ({
    id: r.id,
    customerName: decrypt(r.customerNameCiphertext),
    nie: decrypt(r.nieCiphertext),
    nationality: decrypt(r.nationalityCiphertext),
    email: decrypt(r.emailCiphertext),
    procedureLabel: r.procedureLabel,
    status: r.status,
    createdAt: r.createdAt,
    lastCheckState: r.observations[0]?.availability.split(':', 1)[0] ?? null,
    lastCheckedAt: r.observations[0]?.observedAt ?? null,
    lastTaskStatus: r.workerTasks[0]?.status ?? null,
  })) }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: Request) {
  if (!(await isAdmin())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await request.json().catch(() => null);
  const fields = ['customerName', 'nie', 'nationality', 'email', 'procedureLabel'] as const;
  if (!body || fields.some((field) => typeof body[field] !== 'string' || !body[field].trim())) {
    return NextResponse.json({ error: 'Complete every required field' }, { status: 400 });
  }
  if (fields.some((field) => body[field].length > 250)) {
    return NextResponse.json({ error: 'Fields must be 250 characters or fewer' }, { status: 400 });
  }
  const org = await organization();
  const created = await db.appointmentRequest.create({
    data: {
      organizationId: org.id,
      customerNameCiphertext: encrypt(body.customerName),
      nieCiphertext: encrypt(body.nie),
      nationalityCiphertext: encrypt(body.nationality),
      emailCiphertext: encrypt(body.email),
      provinceCode: '8',
      procedureLabel: body.procedureLabel,
      procedureCode: typeof body.procedureCode === 'string' ? body.procedureCode : null,
    },
  });
  return NextResponse.json({ id: created.id }, { status: 201 });
}

export async function PATCH(request: Request) {
  if (!(await isAdmin())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await request.json().catch(() => null);
  if (!body || typeof body.id !== 'string' || !Object.values(RequestStatus).includes(body.status)) {
    return NextResponse.json({ error: 'Invalid request update' }, { status: 400 });
  }
  const org = await organization();
  const updated = await db.appointmentRequest.updateMany({
    where: { id: body.id, organizationId: org.id },
    data: { status: body.status },
  });
  if (updated.count !== 1) return NextResponse.json({ error: 'Request not found' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
