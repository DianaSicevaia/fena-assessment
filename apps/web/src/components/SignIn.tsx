import { useMutation } from '@tanstack/react-query';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { useSession } from '../state/session';
import { ErrorMessage } from './ui';

/** Seeded demo customers (apps/api/prisma/seed-data.ts), offered for quick testing. */
const DEMO_CUSTOMERS = [
  { email: 'alice@example.com', hint: 'GB · GBP · 3 coupons' },
  { email: 'brian@example.com', hint: 'IE · EUR · 3 coupons' },
  { email: 'ciara@example.com', hint: 'IE · GBP · 100% coupon' },
  { email: 'david@example.com', hint: 'GB · EUR · no coupons' },
  { email: 'emma@example.com', hint: 'GB · GBP · 1 coupon' },
];

/**
 * Email form. The email is checked with the API before anything changes, so a typo leaves
 * the guest session (and its cart) as it was.
 */
export function EmailForm({ submitLabel = 'Continue', onSignedIn }: { submitLabel?: string; onSignedIn?: () => void }) {
  const { signIn } = useSession();
  const [value, setValue] = useState('');
  const inputId = useId();
  const lookup = useMutation({ mutationFn: signIn, onSuccess: () => onSignedIn?.() });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (value.trim()) lookup.mutate(value);
  };

  return (
    <>
      <form onSubmit={submit} className="row">
        <label className="sr-only" htmlFor={inputId}>
          Email
        </label>
        <input
          id={inputId}
          type="email"
          required
          placeholder="customer@example.com"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <button type="submit" className="btn btn-primary" disabled={lookup.isPending}>
          {lookup.isPending ? 'Checking…' : submitLabel}
        </button>
      </form>
      {lookup.isError && <ErrorMessage error={lookup.error} />}
      <details className="demo">
        <summary className="small">Demo customers</summary>
        <ul className="demo-list">
          {DEMO_CUSTOMERS.map((c) => (
            <li key={c.email}>
              <button type="button" className="link-button" disabled={lookup.isPending} onClick={() => lookup.mutate(c.email)}>
                {c.email}
              </button>
              <span className="muted small"> — {c.hint}</span>
            </li>
          ))}
        </ul>
      </details>
    </>
  );
}

/** Full-page prompt, for pages that only make sense for a known customer ("My orders"). */
export function SignIn({ title = 'Who is shopping?', children }: { title?: string; children?: ReactNode }) {
  return (
    <section className="card signin">
      <h1>{title}</h1>
      <p className="muted">
        {children ??
          'There is no login in this demo. Orders are placed with the customer’s email, which decides the currency, the VAT rate and the coupons.'}
      </p>
      <EmailForm />
    </section>
  );
}
