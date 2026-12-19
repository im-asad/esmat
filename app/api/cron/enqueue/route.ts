import { NextResponse } from 'next/server';
import { enqueueDueChecks } from '@/server/queue';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  }

  const result = await enqueueDueChecks();
  return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
}
