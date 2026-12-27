import { NextResponse } from 'next/server';
import { RequestStatus } from '@prisma/client';
import { databaseStartupReason } from '@/appointments/error-reason';
import { isIcpNationality } from '@/appointments/nationalities';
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

function requestFailure(error: unknown) {
  const code = typeof error === 'object' && error !== null
    ? String((error as { code?: unknown; errorCode?: unknown }).code ?? (error as { errorCode?: unknown }).errorCode ?? '')
    : '';
  const message = error instanceof Error ? error.message : '';
  const errorName = error instanceof Error ? error.name : 'UnknownError';
  const startupReason = databaseStartupReason(error);
  console.error('[api/requests] GET failed', { errorName, code: code || undefined, reason: startupReason });
  if (startupReason) {
    return NextResponse.json(
      { error: `Database connection failed (${startupReason}). Check the database settings.` },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  if (code === 'P1001' || code === 'P1002' || code === 'P1003') {
    return NextResponse.json(
      { error: 'Database unavailable. Start local Supabase or check the database URLs.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  if (code === 'P2021' || code === 'P2022') {
    return NextResponse.json(
      { error: 'Database schema is not up to date. Apply the Prisma migrations.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  if (/DATA_ENCRYPTION_KEY|authenticate data|authentication tag/i.test(message)) {
    return NextResponse.json(
      { error: 'Saved request data could not be decrypted. Check that DATA_ENCRYPTION_KEY matches the key used when the records were stored.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  return NextResponse.json(
    { error: 'Could not load requests. Check server logs and DATA_ENCRYPTION_KEY.' },
    { status: 500, headers: { 'Cache-Control': 'no-store' } },
  );
}

export async function GET() {
  if (!(await isAdmin())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  try {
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
  } catch (error) {
    return requestFailure(error);
  }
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
  if (!isIcpNationality(body.nationality)) {
    return NextResponse.json({ error: 'Select a nationality from the ICP portal list' }, { status: 400 });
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
