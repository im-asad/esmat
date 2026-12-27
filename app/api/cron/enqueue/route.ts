import { NextResponse } from 'next/server';
import { runAppointmentChecks } from '@/server/run-checks';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  }

  const result = await runAppointmentChecks();
  return NextResponse.json(result, {
    status: result.status === 'FAILED' ? 500 : 200,
    headers: { 'Cache-Control': 'no-store' },
  });
}
