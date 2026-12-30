import { readMakerNumberEvidence } from '../../lib/sellers/managed-id-review';
import { reviewSellerApplication } from '../../lib/db/repositories/seller-applications';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { companyStoreMakerFixture } from './company-store-maker-fixture';
import { verifiedPayoutSources } from './verified-payout-sources';
import { resolveRuntimeEnvironment } from '../../lib/staging/environment';
import { saveControl } from '../../lib/control-centre/management';
import { readControl } from '../../lib/control-centre/access';
import {
  conversionPanel,
  changeConversion,
} from '../../lib/managed-commerce/conversion';

export async function conversionFixture(
  withLedger = false,
  ordinary = false,
  withoutIdFile = false,
) {
  const objects = new Map<
    string,
    { body: Uint8Array; customMetadata: Record<string, string> }
  >();
  const storage = {
    HASTABAZAAR_PRIVATE_MEDIA_KEYS: JSON.stringify({
      active: 'fixture',
      keys: [
        {
          id: 'fixture',
          key: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
            'base64url',
          ),
        },
      ],
    }),
    MEDIA: {
      async put(
        key: string,
        body: Uint8Array,
        options: { customMetadata: Record<string, string>; onlyIf?: object },
      ) {
        assert.ok(options.onlyIf && !objects.has(key));
        objects.set(key, { body, customMetadata: options.customMetadata });
        return { key };
      },
      async get(key: string) {
        const source = objects.get(key);
        return source
          ? {
              key,
              customMetadata: source.customMetadata,
              size: source.body.length,
              body: new Response(new Uint8Array(source.body)).body,
            }
          : null;
      },
    } as unknown as R2Bucket,
  };
  const [create, guards] = withLedger
    ? (
        await readFile(
          new URL(
            '../../lib/managed-commerce/conversion-receipts.proposal.sql',
            import.meta.url,
          ),
          'utf8',
        )
      ).split('-- Install these statements after the original receipt guards.')
    : [];
  const f = await companyStoreMakerFixture(
    undefined,
    create
      ? (name, sql) =>
          name === '0098_manual_payment_allocations.sql'
            ? sql.replace(
                /CREATE TABLE manual_receipt_uses\([\s\S]*?\);/,
                create,
              )
            : sql
      : undefined,
    withoutIdFile,
  );
  const { db, sqlite, sellerId } = f;
  assert.ok(
    sqlite
      .prepare('PRAGMA database_list')
      .all()
      .every((row) => row.file === ''),
  );
  if (guards) sqlite.exec(guards);
  sqlite.exec(`UPDATE seller_participation_profiles SET application_stage='active' WHERE seller_id='maker';
 UPDATE seller_profiles SET status='under_review' WHERE id='maker';
 INSERT INTO users(id,email,display_name,status,created_at,updated_at) VALUES('helper','helper@local.hastabazaar.test','Fictional helper','active',1,1);
 INSERT INTO user_roles(user_id,role,assigned_at) VALUES('helper','admin',1);
 UPDATE users SET auth_subject=id WHERE id IN ('maker-user','reviewer','helper');`);
  if (!ordinary)
    sqlite.exec(
      "UPDATE seller_profiles SET registration_authority='Sample office',registration_number='Fictional registration',tax_mode='PAN',tax_registration_number='111111111' WHERE id='maker'",
    );
  if (!withoutIdFile)
    for (const kind of ordinary
      ? ['personal_pan']
      : ['business_registration', 'pan_certificate']) {
      sqlite
        .prepare(`INSERT INTO seller_documents(id,seller_id,kind,object_key,original_name,mime_type,size_bytes,status,uploaded_at,reviewed_at,reviewed_by)
    VALUES(?,?,?,?,'Sample.pdf','application/pdf',200,'verified',1,2,'reviewer')`)
        .run(
          kind,
          sellerId,
          ordinary ? 'pan_certificate' : kind,
          'private/seller-documents/maker/' + kind,
        );
    }
  if (withoutIdFile) {
    const number = await readMakerNumberEvidence(db, sellerId, Date.now());
    assert.ok(number && !number.documentId);
    await reviewSellerApplication(db, {
      sellerId,
      actorId: 'reviewer',
      action: 'review_maker_number',
      managedIdentityDetailId: number.detailId,
      requestId: 'fictional-number-check',
      reason: 'Check the fictional number and owner before selling.',
      now: Date.now(),
    });
  }
  await verifiedPayoutSources(f, sellerId);
  if (!withoutIdFile)
    sqlite
      .prepare('INSERT INTO seller_registration_intakes VALUES(?,?,1,?,?,1,1)')
      .run(
        sellerId,
        f.actorId,
        ordinary
          ? JSON.stringify({
              hasBusinessTaxRegistration: ['no'],
              applicantType: ['individual'],
            })
          : '{}',
        ordinary
          ? JSON.stringify({
              personalPanCertificate: {
                id: 'personal_pan',
                kind: 'pan_certificate',
              },
            })
          : JSON.stringify({ panCertificate: { id: 'pan_certificate' } }),
      );
  async function enable(
    on = true,
    key: 'sellerConversion' | 'conversionPayments' = 'sellerConversion',
  ) {
    const { setting } = await readControl(db, key, sellerId);
    await saveControl(db, 'reviewer', {
      key,
      revision: setting.revision,
      currentStart: null,
      starts: null,
      reason: 'Review this fictional seller in memory.',
      rule: {
        mode: on ? 'selected' : 'off',
        shops: on ? [sellerId] : [],
        checks: [],
      },
    });
  }
  const environment = resolveRuntimeEnvironment({
    runtimeEnvironment: 'production',
  });
  const ctx = (role: 'owner' | 'admin' | 'super_admin' = 'owner') => ({
    role,
    actorId:
      role === 'owner' ? f.actorId : role === 'admin' ? 'helper' : 'reviewer',
    sellerId,
    environment,
    storage,
    now: Date.now(),
  });
  const read = async (role?: Parameters<typeof ctx>[0]) => {
    const value = await conversionPanel(db, ctx(role));
    assert.ok(value);
    return value;
  };
  const prepare = async (
    action: string,
    role?: Parameters<typeof ctx>[0],
    fields: Record<string, unknown> = {},
  ) => {
    const view = await read(role);
    return {
      action,
      requestId: crypto.randomUUID(),
      key: view.key,
      revision: view.revision,
      ...(action === 'submit'
        ? { sameOwner: true, accepted: true, context: view.agreement?.context }
        : {}),
      ...(action === 'approve'
        ? {
            verified: true,
            products: view.listings.map((p) => p.id),
            effective: null,
            note: 'Checked the fictional owner and proof.',
          }
        : {}),
      ...fields,
    };
  };
  const act = async (...args: Parameters<typeof prepare>) =>
    changeConversion(db, ctx(args[1]), await prepare(...args));
  return {
    ...f,
    ctx,
    enable,
    act,
    read,
    prepare,
    environment,
    storage,
    objects,
  };
}

import {
  publishCompanyReceivingAccount,
  saveCompanyAccountDraft,
  submitCompanyAccountForReview,
  verifyCompanyAccount,
} from '../../lib/payments/company-accounts';
import { recordBankReceipt } from '../../lib/payments/manual-receipts';
import { companyDetails } from '../../lib/content/company-details';
export async function conversionBank(
  f: Awaited<ReturnType<typeof conversionFixture>>,
  accountDisclosures: string[] = [],
) {
  const { sqlite, db } = f;
  assert.ok(
    sqlite
      .prepare('PRAGMA database_list')
      .all()
      .every((r) => r.file === ''),
  );
  sqlite.exec(`INSERT INTO users(id,email,display_name,status,created_at,updated_at) VALUES('finance','finance@local.hastabazaar.test','Fictional finance','active',1,1);
 INSERT INTO user_roles(user_id,role,assigned_at) VALUES('finance','admin',1);
 INSERT INTO staff_permission_profiles(user_id,permissions_json,version,updated_by,updated_at) VALUES('finance','["payment.receipt.verify"]',1,'reviewer',1);`);
  const context = (expectedRevision: string | null = null) => ({
    requestId: crypto.randomUUID(),
    expectedRevision,
    actorId: 'reviewer',
    now: Date.now(),
  });
  const reason = 'Independently check this fictional company account.';
  const { versionId } = await saveCompanyAccountDraft(db, context(), {
    accountId: null,
    basedOnVersionId: null,
    details: {
      holder: companyDetails.legalName,
      bank: 'Fictional receiving bank',
      branch: 'Test branch',
      accountNumber: 'SAMPLE-BANK-012',
      currency: 'NPR',
      purpose: 'receiving',
    },
    conflictUserIds: accountDisclosures,
    evidenceReference: 'Fictional receiving proof',
    reason,
  });
  await submitCompanyAccountForReview(db, context('0'), { versionId, reason });
  await verifyCompanyAccount(db, context('1'), {
    versionId,
    ownershipConfirmed: true,
    currencyConfirmed: true,
    verificationReference: 'Fictional account review',
    reason,
  });
  await publishCompanyReceivingAccount(db, context('2'), {
    versionId,
    expectedReceivingRevision: 0,
    reason,
  });
  return async (
    options: {
      amount?: number;
      actor?: string;
      bankAt?: number;
      payer?: string;
      reference?: string;
      conflicts?: string[];
    } = {},
  ) => {
    const view = await f.read();
    const reference = options.reference ?? view.payment?.reference;
    assert.ok(reference);
    const ctx = context();
    return recordBankReceipt(
      db,
      { ...ctx, actorId: options.actor ?? 'finance' },
      {
        accountVersionId: versionId,
        transactionIdentity: 'FIXTURE-' + crypto.randomUUID(),
        bankAt: options.bankAt ?? ctx.now,
        amountMinor: options.amount ?? view.quote.due,
        currency: 'NPR',
        payerReference: reference,
        payerUserId: options.payer ?? f.actorId,
        evidenceReference: 'Fictional restricted proof',
        completedCreditConfirmed: true,
        conflictUserIds: options.conflicts ?? [],
        reason: 'Fictional independent receipt check.',
      },
    );
  };
}

export function conversionListings(
  f: Awaited<ReturnType<typeof conversionFixture>>,
  total: number,
) {
  const { sqlite } = f;
  assert.ok(
    sqlite
      .prepare('PRAGMA database_list')
      .all()
      .every((r) => r.file === ''),
  );
  sqlite.exec(
    "INSERT INTO categories(id,slug,name_en,is_active,sort_order,created_at,updated_at) VALUES('craft','craft','Craft',1,1,1,1)",
  );
  const insert =
    sqlite.prepare(`INSERT INTO products(id,seller_id,category_id,slug,sku,name_en,description_en,price_paisa,inventory_quantity,producer,country_of_origin,materials,status,created_at,updated_at)
 VALUES(?,'maker','craft',?,?,?,'Fictional product to review',12000,10,'Fictional Maker','NP','Fictional clay','published',1,1)`);
  for (let i = 1; i <= total; i++) {
    const suffix = String(i).padStart(3, '0');
    insert.run(
      'cup-' + suffix,
      'fictional-cup-' + suffix,
      'TEST-CUP-' + suffix,
      'Fictional cup ' + suffix,
    );
  }
}
