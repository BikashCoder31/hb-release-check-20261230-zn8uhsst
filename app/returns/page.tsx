import { LegalPolicyPage } from '@/components/layout/legal-policy-page';
import { publicLegalPolicies } from '@/lib/content/legal-policies';
import { env } from 'cloudflare:workers';
import { requireDatabase } from '@/lib/db/d1';
import { displayWindows } from '@/lib/returns/purchase-windows';
import { isExtended, returnTimes, standardWindows } from '@/lib/returns/windows';

export const dynamic = 'force-dynamic';

export const metadata = {
  alternates: { canonical: 'https://hastabazaar.com/returns' },
  title: publicLegalPolicies.returns.title,
  description: publicLegalPolicies.returns.description,
};

export default async function Page() {
  const bindings = env as unknown as { DB?: D1Database };
  const times = bindings.DB ? await displayWindows(requireDatabase(bindings)) : standardWindows;
  return <LegalPolicyPage policyKey="returns" currentAnswer={isExtended(times)
    ? `New orders get extra time beyond the standard policy below. ${returnTimes(times)} Earlier orders keep the times saved at checkout.`
    : undefined} />;
}
