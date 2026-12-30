import { commerceOrderFixture } from './commerce-order-fixture';
import { transitionSellerFulfillment } from '../../lib/db/repositories/fulfillment';
import { readControl } from '../../lib/control-centre/access';
import { saveControl } from '../../lib/control-centre/management';
import {
  custodyWorkspace,
  changeCustody,
} from '../../lib/orders/parcel-custody';

export async function custodyFixture(makeOrder = () => commerceOrderFixture(true)) {
  const f = await makeOrder();
  try {
    const db = f.database;
    const setup = async (enabled: boolean) => {
      const current = (await readControl(db, 'warehouseCustody')).setting;
      await saveControl(db, 'owner', {
        key: 'warehouseCustody',
        reason: 'Test storage for one shop.',
        revision: current.revision,
        starts: null,
        currentStart: null,
        rule: enabled
          ? { mode: 'selected', shops: ['seller-a'], checks: [] }
          : { mode: 'paused', shops: [], checks: [] },
      });
    };
    for (const key of ['a', 'b']) {
      const sellerId = 'seller-' + key;
      const selected = f.sqlite
        .prepare('SELECT id FROM order_items WHERE seller_id=?')
        .get(sellerId)!;
      const prepare = {
        orderId: f.orderId,
        sellerId,
        actorId: 'user-' + key,
        itemIds: [String(selected.id)],
        note: 'Prepare the tested parcel.',
        now: Date.now(),
      };
      await transitionSellerFulfillment(db, {
        ...prepare,
        action: 'start_packing',
        requestId: 'pack-' + key,
      });
      await transitionSellerFulfillment(db, {
        ...prepare,
        action: 'ready_for_pickup',
        requestId: 'ready-' + key,
        packedParcelWeightGrams: 410,
      });
    }
    const read = () => custodyWorkspace(db, 'owner');
    const store = (input: Record<string, unknown>) =>
      changeCustody(db, 'owner', input);
    const add = async (site: string, bin: string) =>
      store({
        action: 'location',
        requestId: crypto.randomUUID(),
        expected: (await read()).revision,
        confirmed: true,
        site,
        bin,
        enabled: true,
        placeId: null,
      });
    const receive = async () => {
      const state = await read(),
        parcel = state.ready[0];
      return {
        action: 'receive',
        requestId: crypto.randomUUID(),
        expected: parcel.revision,
        confirmed: true,
        jobId: parcel.jobId,
        placeId: state.bins[0].id,
        receipt: null,
        reference: 'IN-10',
      };
    };
    const transfer = async (action: 'move' | 'release') => {
      const state = await read(),
        parcel = state.current[0];
      return {
        action,
        requestId: crypto.randomUUID(),
        expected: action === 'move' ? parcel.revision : parcel.receipt,
        confirmed: true,
        jobId: parcel.jobId,
        receipt: parcel.receipt,
        reference: action === 'move' ? 'MOVE-10' : 'OUT-10',
        ...(action === 'move' ? { placeId: state.bins[1].id } : {}),
      };
    };
    return { ...f, db, setup, read, store, add, receive, transfer };
  } catch (error) {
    await f.dispose();
    throw error;
  }
}
