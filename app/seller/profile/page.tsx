import { env } from 'cloudflare:workers';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { LockKeyhole } from 'lucide-react';
import { SellerProfileForm } from '@/components/seller/seller-profile-form';
import { ShopHoliday } from '@/components/seller/shop-holiday';
import { showControl } from '@/lib/control-centre/access';
import { holidayEditor } from '@/lib/sellers/holiday-mode';
import { isOpenCorrection } from '@/lib/sellers/profile-sections';
import { ShopProfileSections } from '@/components/seller/shop-profile-sections';
import {
  PublicProfileEditor,
  ProfileCorrections,
  ProfileReviewHistory,
} from '@/components/seller/public-profile-editor';
import { getPublicProfileWorkspace } from '@/lib/sellers/public-profile';
import { PublicProfileError } from '@/lib/sellers/public-profile-types';
import { getProfileContactLocations } from '@/lib/sellers/profile-contact-locations';
import { ProfileContactLocations } from '@/components/seller/profile-contact-locations';
import { AnswerDetails } from '@/components/forms/answer-details';
import { SellerHeading } from '@/components/seller/workspace-ui';
import { requireSellerCenterPage } from '@/lib/auth/seller-center';
import { ApplicantSection } from '@/components/seller/applicant-section';
import { requireDatabase } from '@/lib/db/d1';
import { getPublicMakerProfile } from '@/lib/db/repositories/customers';
import { getEditableSellerProfile } from '@/lib/db/repositories/seller-profile';
import { listFormAnswersForSubjectPage } from '@/lib/db/repositories/form-answers';
import { authorizeFormAnswerRead } from '@/lib/forms/access';
export const dynamic = 'force-dynamic';

export default async function SellerProfilePage({
  searchParams,
}: {
  searchParams?: Promise<{ historyAt?: string; historyId?: string }>;
} = {}) {
  const seller = await requireSellerCenterPage('/seller/profile');
  if (!seller.sellerId)
    return <ApplicantSection viewer={seller} section="profile" />;
  const db = requireDatabase(env as unknown as { DB?: D1Database });
  const profile = seller.approvedSeller
    ? await getEditableSellerProfile(db, seller.sellerId)
    : null;
  const workspace = await getPublicProfileWorkspace(
    db,
    seller.sellerId,
    seller.userId,
    'owner',
  ).catch((error) => {
    if (
      error instanceof PublicProfileError &&
      [403, 404].includes(error.status)
    )
      notFound();
    throw error;
  });
  const contacts = await getProfileContactLocations(
    db,
    seller.sellerId,
    seller.userId,
  );
  const query = await searchParams;
  const at = query?.historyAt ? Number(query.historyAt) : NaN;
  const after =
    Number.isSafeInteger(at) &&
    at >= 0 &&
    query?.historyId &&
    query.historyId.length <= 191
      ? { createdAt: at, id: query.historyId }
      : undefined;
  const { answers, nextCursor } = await listFormAnswersForSubjectPage(db, {
    subjectType: 'seller',
    subjectId: seller.sellerId,
    formId: 'seller.profile',
    after,
  });
  const allowed = await Promise.all(
    answers.map((answer) =>
      authorizeFormAnswerRead(
        db,
        { id: seller.userId, role: 'seller' },
        answer,
      ),
    ),
  );
  if (allowed.some((value) => !value)) notFound();
  const [publicShop, stories] = await Promise.all([
    getPublicMakerProfile(db, seller.sellerId),
    showControl(db, 'shopStories', seller.sellerId),
  ]);
  const holiday = await holidayEditor(db, {
    ...seller,
    sellerId: seller.sellerId,
  });
  return (
    <div>
      <SellerHeading
        eyebrow="Seller Studio"
        title="Shop profile"
        description="Choose what you want to update. You can switch sections without losing your edits."
      >
        {publicShop ? (
          <Link
            href={`/makers/${publicShop.id}`}
            className="section-link text-[#A8232E] underline"
          >
            View public shop →
          </Link>
        ) : null}
      </SellerHeading>
      <ShopProfileSections
        key={seller.userId + ':' + seller.sellerId}
        historyPage={!!after}
        openRequests={workspace.corrections.filter(isOpenCorrection).length}
        panels={{
          'shop-details': (
            <>
              <p className="rounded-xl bg-secondary/70 p-4 text-sm leading-6">
                {!publicShop
                  ? 'Customers cannot see your shop yet. Check your details below.'
                  : stories
                    ? 'Your shop is public. Changes stay private until they are approved and published.'
                    : 'Your shop is public. Your story and workshop are hidden for now. You can still send changes for review. A Super Admin can show your story again.'}
              </p>
              <PublicProfileEditor
                sellerId={seller.sellerId}
                workspace={workspace}
              />
            </>
          ),
          contacts: (
            <ProfileContactLocations
              sellerId={seller.sellerId}
              ownerId={seller.userId}
              workspace={contacts}
            />
          ),
          corrections: (
            <ProfileCorrections
              sellerId={seller.sellerId}
              workspace={workspace}
            />
          ),
          history: (
            <>
              <ProfileReviewHistory history={workspace.history} />
              {answers.length ? (
                <section
                  className="space-y-4"
                  aria-label="Shop profile answer history"
                >
                  <h2 className="font-heading text-2xl">
                    Previous shop profile answers
                  </h2>
                  {answers.map((answer) => (
                    <AnswerDetails key={answer.id} answer={answer} />
                  ))}
                  {nextCursor ? (
                    <Link
                      className="section-link text-[#A8232E] underline"
                      href={`/seller/profile?historyAt=${nextCursor.createdAt}&historyId=${encodeURIComponent(nextCursor.id)}#history`}
                    >
                      Next 50 answers
                    </Link>
                  ) : null}
                </section>
              ) : null}
            </>
          ),
          workshop: profile ? (
            <>
              <div className="flex items-start gap-3 rounded-xl border bg-secondary/70 p-4 text-sm leading-6">
                <LockKeyhole
                  aria-hidden="true"
                  className="mt-1 size-5 shrink-0 text-primary"
                />
                <p>
                  We check changes to your registration, tax and bank details
                  before we use them.
                </p>
              </div>
              <SellerProfileForm
                profile={profile}
                sellerId={seller.sellerId}
                accountId={seller.userId}
              />
            </>
          ) : null,
          holiday: holiday ? (
            <ShopHoliday
              key={seller.sellerId + ':' + holiday.state.revision}
              sellerId={seller.sellerId}
              actorId={seller.userId}
              {...holiday}
            />
          ) : null,
        }}
      />
    </div>
  );
}

export const metadata = { title: 'Shop profile · Seller Studio' };
