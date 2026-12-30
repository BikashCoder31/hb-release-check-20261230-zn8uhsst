import { readFileSync } from 'node:fs';
import { custodyFixture } from './parcel-custody-fixture';
import { commerceOrderFixture } from './commerce-order-fixture';
import {
  allocateBankReceipt,
  recordBankReceipt,
} from '../../lib/payments/manual-receipts';
import { readControl } from '../../lib/control-centre/access';
import { controlPanel, saveControl } from '../../lib/control-centre/management';
import { saveDeliveryPartner } from '../../lib/delivery/partners';
import { prepareSellerParcels } from '../../lib/operations/parcels';
import {
  combinedWorkspace,
  changeCombinedShipping,
  type CombinedAction,
} from '../../lib/orders/combined-shipping';

async function order(prepaid: boolean, solo: boolean) {
  const f = await commerceOrderFixture(true, 0, prepaid);
  try {
    for (const [table, file] of [
      ['delivery_partners', '0171_delivery_partners'],
      ['seller_parcel_weights', '0168_packed_parcel_weight'],
    ]) {
      if (
        !f.sqlite.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(table)
      )
        f.sqlite.exec(
          readFileSync(
            new URL('../../drizzle/' + file + '.sql', import.meta.url),
            'utf8',
          ),
        );
    }
    if (
      !f.sqlite
        .prepare(
          "SELECT 1 FROM pragma_table_info('shipping_jobs') WHERE name='delivery_failure_reason'",
        )
        .get()
    )
      f.sqlite.exec(
        readFileSync(
          new URL(
            '../../drizzle/0165_delivery_failure_reasons.sql',
            import.meta.url,
          ),
          'utf8',
        ),
      );
    if (!solo)
      f.sqlite
        .exec(`INSERT INTO users(id,auth_subject,email,display_name,locale,status,created_at,updated_at) VALUES ('reviewer','reviewer','reviewer@example.test','Review','en-NP','active',1,1);
 INSERT INTO user_roles(user_id,role,assigned_at) VALUES ('reviewer','super_admin',1);`);
    if (prepaid) {
      const ctx = (
        requestId: string,
        expectedRevision: string | null = null,
      ) => ({ actorId: 'owner', requestId, expectedRevision, now: Date.now() });
      const cash = f.placed.grandTotalPaisa;
      const receipt = await recordBankReceipt(
        f.database,
        ctx('actual-original-cash'),
        {
          accountVersionId: f.accountVersionId!,
          transactionIdentity: 'FICTIONAL-ORIGINAL-PREPAID',
          bankAt: Date.now() - 1000,
          amountMinor: cash,
          currency: 'NPR',
          payerReference: 'Fictional original buyer',
          payerUserId: 'checkout-buyer',
          evidenceReference: 'FICTIONAL-COMPLETED-CREDIT',
          completedCreditConfirmed: true,
          conflictUserIds: [],
          reason:
            'Independently verify the actual fictional original customer credit.',
        },
      );
      await allocateBankReceipt(f.database, ctx('original-allocation', '0'), {
        receiptId: receipt.id,
        orderId: f.orderId,
        amountPaisa: cash,
        expectedWindowRevision: 0,
        matchingBasis: 'Original customer and exact fictional order reference.',
        exceptionApproval: null,
      });
      await prepareSellerParcels(f.database, {
        orderId: f.orderId,
        actorId: 'owner',
        requestId: 'prepared',
        now: Date.now(),
      });
    }
    return f;
  } catch (error) {
    await f.dispose();
    throw error;
  }
}

export async function combinedFixture(prepaid = true, { solo = false } = {}) {
  const f = await custodyFixture(() => order(prepaid, solo));
  try {
    const { db } = f;
    const partner = {
      id: 'hand',
      name: 'Example courier',
      status: 'in_use' as const,
      bookingMode: 'manual',
      collectsCod: false,
      trackingPattern: 'https://track.example.test/{number}',
      makeDefault: false,
      expectedRevision: null,
      requestId: 'courier-add-hand',
      now: Date.now(),
    };
    await saveDeliveryPartner(db, 'owner', partner);
    const setup = async (
      enabled: boolean,
      key: 'combinedShipping' | 'warehouseCustody' = 'combinedShipping',
      starts: number | null = null,
    ) => {
      const current = (await readControl(db, key)).setting;
      await saveControl(db, 'owner', {
        key,
        reason: 'Check two sealed parcels from different shops.',
        revision: current.revision,
        starts,
        currentStart: current.planned?.at ?? null,
        rule: { mode: enabled ? 'on' : 'paused', shops: [], checks: [] },
      });
      const pending = (await controlPanel(db)).requests.find(
        (r) => r.change.key === key,
      );
      if (pending)
        await saveControl(db, solo ? 'owner' : 'reviewer', {
          key,
          decision: 'approve',
          id: pending.id,
          reason: 'Reviewed the isolated controls.',
        });
    };
    await f.add('North warehouse', 'A1');
    await setup(true, 'warehouseCustody');
    await f.store(await f.receive());
    await f.store({ ...(await f.receive()), reference: 'IN-11' });
    const read = (actor = 'owner') => combinedWorkspace(db, actor);
    const command = async (action: CombinedAction, actor = 'owner') => {
      const row = (await read(actor)).rows[0];
      return {
        action,
        requestId: crypto.randomUUID(),
        orderId: f.orderId,
        jobIds: row.snapshot.pieces.map((p) => p.jobId),
        expectedRevision: row.expectedRevision,
        reason: 'Confirmed with the courier and checked the seal.',
        confirmed: true,
        ...(action === 'propose'
          ? {
              partnerId: partner.id,
              weightGrams: 950,
              quotePaisa: 14500,
              quoteReference: 'RATE-1',
              sealReference: 'SEAL-20',
            }
          : action === 'book'
            ? { trackingCode: 'ONE-1234' }
            : action === 'fail'
              ? { failureReason: 'not_reached' }
              : {}),
      };
    };
    const send = (input: Record<string, unknown>, actor = 'owner') =>
      changeCombinedShipping(db, actor, input);
    const act = async (action: CombinedAction, actor = 'owner') =>
      send(await command(action, actor), actor);
    return { ...f, partner, enable: setup, desk: read, command, send, act };
  } catch (error) {
    await f.dispose();
    throw error;
  }
}
