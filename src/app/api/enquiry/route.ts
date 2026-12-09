import { NextResponse } from 'next/server';

type Enquiry = { name: string; email: string; arrival: string; departure: string; guests: number; message?: string };

function validate(b: Partial<Enquiry>): string | null {
  if (!b.name || b.name.trim().length < 2) return 'Please enter your name.';
  if (!b.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.email)) return 'Please enter a valid email.';
  if (!b.arrival || !b.departure || new Date(b.departure) <= new Date(b.arrival)) return 'Please choose valid dates.';
  if (!b.guests || b.guests < 1 || b.guests > 12) return 'Guests must be between 1 and 12.';
  return null;
}

export async function POST(req: Request) {
  let body: Partial<Enquiry>;
  try { body = await req.json(); } catch { return NextResponse.json({ ok: false, error: 'Invalid request.' }, { status: 400 }); }
  const error = validate(body);
  if (error) return NextResponse.json({ ok: false, error }, { status: 422 });
  // TODO: connect to the booking system or an email service (e.g. Resend) here.
  console.info('[enquiry]', { ...body, message: body.message?.slice(0, 2000) });
  return NextResponse.json({ ok: true });
}
