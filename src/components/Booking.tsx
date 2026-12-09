'use client';
import { useState } from 'react';

export default function Booking() {
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  const [error, setError] = useState('');
  const today = new Date().toISOString().slice(0, 10);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setState('sending');
    const res = await fetch('/api/enquiry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...Object.fromEntries(f), guests: Number(f.get('guests')) }),
    }).catch(() => null);
    const json = await res?.json().catch(() => null);
    if (res?.ok && json?.ok) setState('sent');
    else { setState('error'); setError(json?.error ?? 'Something went wrong. Please try again.'); }
  }

  if (state === 'sent') return <p className="sent">Thank you. We will reply within a day.</p>;
  return (
    <form className="booking" onSubmit={submit}>
      <label>Name<input name="name" required autoComplete="name" /></label>
      <label>Email<input name="email" type="email" required autoComplete="email" /></label>
      <div className="row">
        <label>Arrival<input name="arrival" type="date" min={today} required /></label>
        <label>Departure<input name="departure" type="date" min={today} required /></label>
        <label>Guests<input name="guests" type="number" min={1} max={12} defaultValue={2} required /></label>
      </div>
      <label>Message<textarea name="message" rows={2} placeholder="Occasion, chef, transfers…" /></label>
      {state === 'error' && <p className="err">{error}</p>}
      <button className="primary" disabled={state === 'sending'}>{state === 'sending' ? 'Sending…' : 'Request availability'}</button>
    </form>
  );
}
