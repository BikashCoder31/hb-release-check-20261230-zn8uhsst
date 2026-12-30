import Link from 'next/link';
import type {
  PaymentCheck,
  PaymentReadiness,
} from '@/lib/payments/local-check';

export function PaymentReadinessPanel({ data }: { data: PaymentReadiness }) {
  if (!data.simulated)
    return <p>Open the checked local preview to test payments.</p>;

  return (
    <div className="space-y-2 text-sm leading-6">
      <p>
        This test uses a sample order. No money moves. It cannot tell you if a
        bank transfer arrived.
      </p>
      <dl className="divide-y">
        {[
          [
            'New orders',
            data.orders ? 'On' : 'Check New orders in Control Centre',
          ],
          [
            'Cash on delivery',
            data.cod ? 'Records ready' : 'Check cash records',
          ],
          ['Bank transfer', data.bank ? 'Account ready' : 'Check bank setup'],
          ['Fonepay QR', data.qr ? 'Ready for a test' : 'Test unavailable'],
        ].map(([label, value]) => (
          <div
            key={label}
            className="flex flex-wrap justify-between gap-x-3 py-1.5"
          >
            <dt>{label}</dt>
            <dd className="font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
      {!data.bank && (
        <p>
          A Super Admin can check the receiving account in{' '}
          <Link
            className="font-semibold underline"
            href="/admin/business-settings#company-bank-accounts"
          >
            Company bank accounts
          </Link>
          .
        </p>
      )}
      {(!data.cod || !data.qr) && (
        <p>
          Ask the service owner to check the local{' '}
          {!data.cod && !data.qr ? 'cash and QR' : data.qr ? 'cash' : 'QR'}{' '}
          payment records.
        </p>
      )}
      <p className="text-[#465573]">
        Checkout still checks each cart and delivery. The courier must accept
        cash for cash orders.
      </p>
    </div>
  );
}

export function PaymentCheckResult({ result }: { result: PaymentCheck }) {
  return (
    <div className="space-y-2 text-sm leading-6">
      <output className="block font-semibold">
        {result.passed ? 'Payment test passed.' : 'Payment test stopped.'} No
        money moved.
      </output>
      <ol className="space-y-2">
        {result.steps.map(({ name, passed, detail }) => (
          <li key={name}>
            <p className="font-semibold">
              {name} ·{' '}
              <span className={passed ? 'text-[#266044]' : 'text-[#8b4119]'}>
                {passed ? 'Passed' : 'Needs help'}
              </span>
            </p>
            <p>{detail}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}
