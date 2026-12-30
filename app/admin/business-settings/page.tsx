import { env } from 'cloudflare:workers';
import Link from 'next/link';
import { BusinessSettingsManager } from '@/components/admin/business-settings-manager';
import { CommonFeePolicy } from '@/components/admin/common-fee-policy';
import { CompanyBankAccounts } from '@/components/admin/company-bank-accounts';
import { AdminPageTitle } from '@/components/admin/page-help';
import { StaffFormHistoryLinks } from '@/components/admin/staff-form-history-links';
import { requireStaffPage } from '@/lib/auth/staff';
import { getCommonFeeState } from '@/lib/commission/coordinated-policy';
import { businessSettingDefinitions } from '@/lib/configuration/definitions';
import { requireDatabase } from '@/lib/db/d1';
import {
  getBusinessSettingForManagement,
  listBusinessSettingHistory,
} from '@/lib/db/repositories/business-settings';
import { priceAdditionAccess } from '@/lib/products/price-addition-access';
import { can } from '@/lib/marketplace/permissions';
import { displayWindows } from '@/lib/returns/purchase-windows';
import { getCompanyAccountWorkspace } from '@/lib/payments/company-accounts';
import { resolveRuntimeEnvironment } from '@/lib/staging/environment';
import { listingAiConfig, listingAiUsage } from '@/lib/products/listing-ai';
import { supportAiConfig, supportAiStatus } from '@/lib/support/ai-replies';

export const dynamic = 'force-dynamic';

export default async function BusinessSettingsPage({
  searchParams,
}: { searchParams?: Promise<{ setting?: string; returnTo?: string }> } = {}) {
  const staff = await requireStaffPage('/admin/business-settings', 'business_settings.view');
  const database = requireDatabase(env as unknown as { DB?: D1Database });
  const now = new Date().getTime();
  const isSuperAdmin = staff.role === 'super_admin';
  const params = await searchParams;
  const returnTo = params?.returnTo;
  const backHref = typeof returnTo === 'string' && /^\/admin(?:\/|\?)/.test(returnTo) && !returnTo.includes('\\') ? returnTo : null;
  if (isSuperAdmin && params?.setting === 'company-bank-accounts') {
    const companyAccounts = await getCompanyAccountWorkspace(database, staff.id, now).catch(() => null);
    return (
      <div className="min-w-0 space-y-5 text-[#14213D]">
        <nav className="flex flex-wrap gap-x-5" aria-label="Back links">
          <Link className="section-link" href="/admin/business-settings">Back to business settings</Link>
          {backHref ? <Link className="section-link" href={backHref} prefetch={false}>Back to review queue</Link> : null}
        </nav>
        <AdminPageTitle><h1 className="font-heading text-[1.75rem] font-semibold">Business settings</h1></AdminPageTitle>
        <CompanyBankAccounts workspace={companyAccounts} />
      </div>
    );
  }
  const bindings = env as unknown as Record<string, string | undefined>;
  const environment = resolveRuntimeEnvironment({
    runtimeEnvironment: bindings.HASTABAZAAR_RUNTIME_ENV,
    nodeEnvironment: bindings.NODE_ENV ?? process.env.NODE_ENV,
    appOrigin: bindings.APP_ORIGIN,
  });
  const canManageFees = can(staff, 'commercial_policy.manage');
  const definitions = businessSettingDefinitions.filter(definition => {
    if (definition.key === 'price_addition_policy') return isSuperAdmin;
    if (definition.key === 'support_ai_replies_enabled' || definition.key.startsWith('seller_listing_ai_')) return isSuperAdmin;
    if (definition.key === 'open_box_service_area_codes') return isSuperAdmin;
    return !definition.affectedSurfaces.some(surface => surface === 'rider');
  });
  const [initialSettings, commonFee, priceAccess] = await Promise.all([
    Promise.all(definitions.map(async (definition) => {
      const parked = definition.key === 'open_box_service_area_codes';
      const [effective, history] = await Promise.all([
        getBusinessSettingForManagement(database, definition.key, now),
        parked ? [] : listBusinessSettingHistory(database, definition.key),
      ]);
      return {
        key: definition.key,
        label: definition.label,
        description: definition.description,
        sensitivity: definition.sensitivity,
        changeControl: definition.changeControl,
        effectiveMode: definition.effectiveMode,
        snapshotOnTransaction: definition.snapshotOnTransaction,
        affectedSurfaces: definition.affectedSurfaces,
        requiredCapability: definition.requiredCapability,
        effective,
        history,
      };
    })),
    canManageFees ? getCommonFeeState(database, now).catch(() => null) : null,
    isSuperAdmin ? priceAdditionAccess(database) : undefined,
  ]);
  const aiSetting = initialSettings.find(item => item.key === 'support_ai_replies_enabled')?.effective;
  const aiStatus = aiSetting?.value === true
    ? await supportAiStatus(database, supportAiConfig(), now, aiSetting.versionId).catch(() => 'unavailable' as const)
    : undefined;
  const listingAi = isSuperAdmin ? {
    configured: Boolean(listingAiConfig()),
    usage: await listingAiUsage(database, now).catch(() => null),
  } : undefined;
  return (
    <div className="min-w-0 space-y-5 text-[#14213D]">
      {backHref ? <Link className="section-link" href={backHref} prefetch={false}>Back to review queue</Link> : null}
      <AdminPageTitle><h1 className="font-heading text-[1.75rem] font-semibold">Business settings</h1></AdminPageTitle>
      <BusinessSettingsManager
        actorId={staff.id}
        simulationAllowed={Boolean(bindings.HASTABAZAAR_RUNTIME_ENV?.trim()) && environment.simulationAllowed}
        initialSettings={initialSettings}
        asOf={now}
        initialKey={initialSettings.find(item => item.key === params?.setting)?.key}
        businessPage={{
          editable: can(staff, 'business_settings.manage'),
          canManageFees,
          priceAccess,
          parkedHref: isSuperAdmin ? '/admin/not-in-use' : undefined,
          returnWindowDays: (await displayWindows(database)).generalRequestWindowDays,
          aiStatus,
          listingAi,
        }}
        commissionEditor={commonFee ? (
          <CommonFeePolicy actorId={staff.id} state={commonFee} editable={isSuperAdmin} embedded />
        ) : null}
      />
      <details className="group border-y border-[#E4DACA]">
        <summary className="flex min-h-11 cursor-pointer items-center px-1 text-sm font-semibold">Related settings and records</summary>
        <nav aria-label="Related settings" className="flex flex-wrap gap-x-5 pb-2 text-sm font-semibold">
          {canManageFees ? <>
            <Link href="/admin/commission" className="inline-flex min-h-11 items-center underline">Manage commission rates and earnings</Link>
            <Link href="/admin/fees" className="inline-flex min-h-11 items-center underline">Fees and programs</Link>
          </> : null}
          {isSuperAdmin && canManageFees ? <Link href="/admin/fee-waivers" className="inline-flex min-h-11 items-center underline">Customer marketplace fee waivers</Link> : null}
          {isSuperAdmin ? <Link href="/admin/delivery-rates" className="inline-flex min-h-11 items-center underline">Delivery rates</Link> : null}
        </nav>
        {isSuperAdmin ? <StaffFormHistoryLinks entries={[
          { kind: 'business-settings', label: 'Business setting answers' },
          { kind: 'homepage-hero-settings', label: 'Homepage hero answers' },
          { kind: 'homepage-occasion-settings', label: 'Homepage occasion answers' },
        ]} /> : null}
      </details>
      {isSuperAdmin ? (
        <section id="company-bank-accounts" aria-labelledby="company-bank-heading" className="scroll-mt-20 space-y-2 rounded-2xl border bg-card p-5">
          <h2 id="company-bank-heading" className="font-heading text-2xl">Company bank accounts</h2>
          <p className="text-sm">Save your settings first. We record who opens these private bank details and when.</p>
          {/* A form keeps link prefetching from opening the audited workspace. */}
          <form method="get" action="/admin/business-settings">
            {backHref ? <input type="hidden" name="returnTo" value={backHref} /> : null}
            <button type="submit" name="setting" value="company-bank-accounts" className="min-h-11 rounded border px-4 py-2 font-semibold">
              Open company bank accounts
            </button>
          </form>
        </section>
      ) : null}
    </div>
  );
}

export const metadata = { title: 'Business settings · Admin' };
