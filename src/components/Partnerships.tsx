"use client";
import { useState, type FormEvent } from "react";
import { MagneticButton } from './ui/MagneticButton';
import { FormNotice, Honeypot, SelectField, TextAreaField, TextField } from './forms/Field';
import { Turnstile } from './forms/Turnstile';
import { usePublicConfig, usePublicSettings } from '@/lib/usePublicConfig';
import { clientValidate } from '@/lib/useJsonSubmit';
import { BUDGET_RANGES, partnershipSchema } from '@/lib/validators';

type Status = 'idle' | 'submitting' | 'success' | 'error';

const empty = {
  projectName: '',
  collectionSize: '',
  intendedUse: '',
  budgetRange: '',
  timeline: '',
  collectionLink: '',
  email: '',
  xHandle: '',
  message: '',
};

export function Partnerships() {
  const config = usePublicConfig();
  const settings = usePublicSettings();
  const responseHours = settings?.partnershipResponseHours ?? 48;
  const turnstileSiteKey = config?.turnstileEnabled && config.turnstileSiteKey ? config.turnstileSiteKey : null;

  const [form, setForm] = useState(empty);
  const [website, setWebsite] = useState('');
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileReset, setTurnstileReset] = useState(0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<Status>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const [reference, setReference] = useState<string | null>(null);
  const [lock, setLock] = useState(false);

  const set = (key: keyof typeof empty) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const value = e.target.value;
    setForm((f) => ({ ...f, [key]: value }));
    if (errors[key]) setErrors((p) => ({ ...p, [key]: '' }));
  };
  const setValue = (key: keyof typeof empty) => (value: string) => {
    setForm((f) => ({ ...f, [key]: value }));
    if (errors[key]) setErrors((p) => ({ ...p, [key]: '' }));
  };
  const err = (k: string) => errors[k] || null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (lock) return;

    const payload = { ...form, turnstileToken: turnstileToken || undefined, website };
    const clientErrors = clientValidate(partnershipSchema, payload);
    if (clientErrors) {
      setErrors(clientErrors);
      setStatus('error');
      setMessage(null);
      return;
    }

    setLock(true);
    setStatus('submitting');
    setMessage(null);
    setErrors({});
    try {
      const res = await fetch('/api/partnership', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
      const data = (await res.json().catch(() => null)) as { reference?: string; error?: { message?: string; fields?: Record<string, string> | null; details?: Record<string, string> | null } } | null;
      if (!res.ok) {
        setErrors(data?.error?.fields ?? data?.error?.details ?? {});
        setMessage(data?.error?.message ?? 'That didn’t send. Give it another try?');
        setStatus('error');
        setTurnstileToken('');
        setTurnstileReset((k) => k + 1);
        return;
      }
      setReference(data?.reference ?? null);
      setForm(empty);
      setTurnstileToken('');
      setTurnstileReset((k) => k + 1);
      setStatus('success');
    } catch {
      setMessage('Looks like a connection blip, so your inquiry didn’t send. Try again?');
      setStatus('error');
    } finally {
      setLock(false);
    }
  };

  return (
    <section id="partnerships" className="relative py-24 md:py-32 px-6 md:px-12 xl:px-24 bg-[#0a0a0a] border-y border-[#1A1A1A]">
      <div className="max-w-[1600px] mx-auto">
        <div className="grid grid-cols-[minmax(0,1fr)] lg:grid-cols-[1fr_1.2fr] gap-12 md:gap-16 items-start">
          <div>
            <div className="flex items-center gap-3 mb-6">
              <span className="font-mono text-[10px] tracking-[0.3em] text-[#FF4D00]">04 / PARTNERSHIPS</span>
              <div className="w-12 h-[1px] bg-[#FF4D00]" />
            </div>
            <h2 className="font-display font-black leading-[0.85] tracking-tighter uppercase" style={{ fontSize: 'var(--fs-h2)' }}>
              For<br/>
              <span className="foil-text wrap-anywhere">Clubs</span><br/>
              Not Just<br/>
              <span className="font-light italic lowercase">Collectors</span>
            </h2>

            <div className="mt-8 space-y-4">
              <div className="p-6 bg-[#111] border border-[#1A1A1A]">
                <div className="font-mono text-[10px] tracking-widest text-[#FF4D00] mb-2">CASE STUDY: APE REUNION</div>
                <div className="font-bold text-[18px] leading-tight">200 slabs • 9 day turnaround • IRL drop in Miami</div>
                <div className="font-body text-[13px] leading-relaxed text-[#F5F3EF]/60 mt-3">
                  &ldquo;Nemo turned our digital meetup into physical grails. Holders still post them six months later. Best community activation we&apos;ve ever run.&rdquo; (Ape Reunion Team)
                </div>
                <div className="mt-4 flex gap-2">
                  <span className="font-mono text-[9px] px-2 py-1 bg-[#1A1A1A] border border-[#2A2A2A]">200 UNITS</span>
                  <span className="font-mono text-[9px] px-2 py-1 bg-[#1A1A1A] border border-[#2A2A2A]">CRACKED ICE</span>
                  <span className="font-mono text-[9px] px-2 py-1 bg-[#FF4D00] text-white">SOLD OUT</span>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                {[
                  { k: 'Min Project', v: '25 slabs' },
                  { k: 'Discount', v: 'Up to 45%' },
                  { k: 'Turnaround', v: '7-14 days' },
                ].map(s => (
                  <div key={s.k} className="p-3 bg-[#080808] border border-[#1A1A1A] text-center">
                    <div className="font-mono text-[9px] text-[#F5F3EF]/30">{s.k}</div>
                    <div className="font-bold text-[13px] mt-1 tabular">{s.v}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <form onSubmit={submit} noValidate className="relative border border-[#1A1A1A] bg-[#080808] p-6 md:p-8">
            <div className="flex items-center justify-between mb-8 gap-4">
              <h3 className="font-display font-bold text-[20px] tracking-tight uppercase">Let&apos;s Talk Slabs</h3>
              <span className="font-mono text-[10px] px-2 py-1 bg-[#FF4D00] text-white whitespace-nowrap">RESPONSE &lt; {responseHours}H</span>
            </div>

            {status === 'success' ? (
              <FormNotice tone="success" title="Got it. It&apos;s in Nemo&apos;s inbox" className="mb-6">
                Thanks, that landed in Nemo&apos;s inbox{reference ? ` (ref ${reference})` : ''}. Expect a quick acknowledgement now and a real human reply within {responseHours} hours.
              </FormNotice>
            ) : null}
            {status === 'error' && message ? (
              <FormNotice tone="error" title="Not sent" className="mb-6">
                {message}
              </FormNotice>
            ) : null}

            <div className="space-y-4">
              <div className="grid md:grid-cols-2 gap-4">
                <TextField label="Project name" value={form.projectName} onChange={set('projectName')} placeholder="Ape Reunion Miami" autoComplete="organization" error={err('projectName')} required />
                <TextField label="Collection size" value={form.collectionSize} onChange={set('collectionSize')} placeholder="e.g. 10k holders" error={err('collectionSize')} required />
              </div>
              <div className="grid md:grid-cols-2 gap-4">
                <TextField label="Intended use" value={form.intendedUse} onChange={set('intendedUse')} placeholder="Holder drop, IRL event, giveaway…" error={err('intendedUse')} required />
                <TextField label="Timeline needs" value={form.timeline} onChange={set('timeline')} placeholder="In hand by Dec 1" error={err('timeline')} required />
              </div>
              <div className="grid md:grid-cols-2 gap-4">
                <SelectField label="Budget range" placeholder="Pick a range" options={BUDGET_RANGES.map(b => ({ value: b, label: b }))} value={form.budgetRange} onValueChange={setValue('budgetRange')} error={err('budgetRange')} required />
                <TextField label="Collection / contract link" hint="optional" type="url" inputMode="url" value={form.collectionLink} onChange={set('collectionLink')} placeholder="https://…" error={err('collectionLink')} />
              </div>
              <div className="grid md:grid-cols-2 gap-4">
                <TextField label="Contact email" type="email" inputMode="email" autoComplete="email" value={form.email} onChange={set('email')} placeholder="you@project.com" error={err('email')} required />
                <TextField label="X handle" hint="optional" value={form.xHandle} onChange={set('xHandle')} placeholder="@yourproject" autoComplete="off" error={err('xHandle')} />
              </div>
              <TextAreaField label="Anything else" hint="optional" value={form.message} onChange={set('message')} placeholder="Finishes, quantities per tier, deadlines, references…" rows={4} error={err('message')} />

              <Honeypot value={website} onChange={setWebsite} />
              {turnstileSiteKey ? (
                <Turnstile siteKey={turnstileSiteKey} onToken={setTurnstileToken} onExpire={() => setTurnstileToken('')} onError={() => setTurnstileToken('')} resetKey={turnstileReset} />
              ) : null}
              {err('turnstile') ? <p role="alert" className="font-mono text-[10px] text-[#FF4D00]">{err('turnstile')}</p> : null}

              <MagneticButton type="submit" variant="light" size="lg" cursorLabel="SEND" className="w-full" disabled={status === 'submitting'}>
                {status === 'submitting' ? 'Sending…' : 'Send It — Nemo Replies Personally'}
              </MagneticButton>

              <div className="font-mono text-[9px] text-center text-[#F5F3EF]/30">
                Straight to a human. No bots, no auto-quotes. Nemo reads every partnership note himself and replies within {responseHours} hours.
              </div>
            </div>
          </form>
        </div>
      </div>
    </section>
  );
}
