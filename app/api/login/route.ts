import { NextResponse } from 'next/server';
import { makeSessionToken, sessionCookie, validPassword } from '@/server/session';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const password = typeof body?.password === 'string' ? body.password : '';
  if (!password || !validPassword(password)) {
    return NextResponse.json({ error: 'Invalid password' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  }
  const response = NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
  response.cookies.set(sessionCookie.name, makeSessionToken(), sessionCookie.options);
  return response;
}
