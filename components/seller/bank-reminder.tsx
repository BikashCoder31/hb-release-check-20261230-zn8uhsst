import Link from 'next/link';
import type { BankMilestone } from '@/lib/sellers/bank-options';

const copy = {
  registration: ['Get paid', 'You can add your bank account now or later. We’ll check it before your first payout.'],
  sale: ['You’ve made a sale', 'Add your bank details now so we have time to check them before your first payout.'],
  earnings: ['You have unpaid earnings', 'We need to check your bank account before we can pay you. Other payout checks still apply.'],
};

export function BankReminder({stage}:{stage:BankMilestone}) {
  const [heading,detail]=copy[stage];
  return <section aria-labelledby="seller-finish-bank" className={'flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-2xl border p-5 '+
    (stage==='earnings'?'border-[#D5B47F] bg-[#FFF6E4]':'border-[#E4DACA] bg-white')}>
    <div className="min-w-0 flex-1 basis-60">
      <h2 id="seller-finish-bank" className="font-bold">{heading}</h2>
      <p className="mt-1 text-sm leading-relaxed text-[#465573]">{detail}</p>
    </div>
    <Link href="/seller/finance#bank-details" className="section-link inline-flex min-h-11 items-center underline">Add bank details</Link>
  </section>;
}
