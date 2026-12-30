import { readFileSync } from 'node:fs';
import { fixture } from './cancellation-fulfillment-fixture';
import { packedWeightSchemaAvailable } from '../../lib/shipping/packed-weight-storage';
import { transitionSellerFulfillment } from '../../lib/db/repositories/fulfillment';
import { readControl } from '../../lib/control-centre/access';
import { saveControl } from '../../lib/control-centre/management';
import {
  custodyWorkspace,
  changeCustody,
} from '../../lib/orders/parcel-custody';
import {
  inventoryWorkspace,
  changeInventory,
} from '../../lib/orders/warehouse-inventory';
export async function warehouseFixture({ weights = true } = {}) {
  const f = await fixture(),
    db = f.db,
    actor = 'reviewer';
  try {
    // fixture() verifies every attached database is in memory.
    if (weights && !(await packedWeightSchemaAvailable(db)))
      f.sqlite.exec(
        readFileSync('drizzle/0168_packed_parcel_weight.sql', 'utf8'),
      );
    const setup = async (
      key: 'warehouseCustody' | 'warehouseInventory',
      enabled = true,
      starts: number | null = null,
    ) => {
      const current = (await readControl(db, key)).setting;
      return saveControl(db, actor, {
        key,
        reason: 'Test stock for one shop.',
        revision: current.revision,
        starts,
        currentStart: null,
        rule: enabled
          ? { mode: 'selected', shops: ['registered'], checks: [] }
          : { mode: 'paused', shops: [], checks: [] },
      });
    };
    const location = async (site: string, bin: string) =>
      changeCustody(db, actor, {
        action: 'location',
        requestId: crypto.randomUUID(),
        expected: (await custodyWorkspace(db, actor)).revision,
        confirmed: true,
        site,
        bin,
        enabled: true,
        placeId: null,
      });
    await location('North', 'A1');
    await location('South', 'B2');
    const read = () => inventoryWorkspace(db, actor);
    const send = (body: Record<string, unknown>) =>
      changeInventory(db, actor, body);
    const payload = (
      action: string,
      expected: string,
      extras: Record<string, unknown> = {},
    ) => ({
      requestId: crypto.randomUUID(),
      action,
      expected,
      confirmed: true,
      reference: 'WH-' + crypto.randomUUID().slice(0, 10),
      note: 'Fictional stock count checked.',
      ...extras,
    });
    const drill = async (
      action:
        | 'scanPhoto'
        | 'scanReader'
        | 'handoff'
        | 'track'
        | 'back'
        | 'problem',
    ) => {
      const { sample, progress } = await read();
      const scan = action === 'scanPhoto' || action === 'scanReader';
      return {
        action,
        expected: scan
          ? sample.revision
          : (progress?.revision ?? sample.revision),
        requestId: crypto.randomUUID(),
        confirmed: true,
        ...(scan
          ? { printerCode: sample.code }
          : action === 'problem'
            ? { note: 'Fictional printer fault.' }
            : {
                reference: 'WH-' + crypto.randomUUID().slice(0, 10),
                ...(action === 'handoff'
                  ? { courierName: 'Fictional Courier' }
                  : {}),
              }),
      };
    };
    const station = async () => {
      await send(await drill('scanPhoto'));
      await send(await drill('handoff'));
      await send(await drill('track'));
      return send(await drill('back'));
    };
    const receive = async (quantity = 1) => {
      const { offers, bins } = await read(),
        offer = offers.find((row) => row.offerId === 'medium')!;
      return payload('receive', offer.expected, {
        offerId: offer.offerId,
        quantity,
        placeId: bins.find((b) => b.enabled)!.id,
      });
    };
    const step = async (
      action: string,
      extras: Record<string, unknown> = {},
    ) => {
      const row = (await read()).current[0];
      return send(
        payload(action, row.revision, { lotId: row.lotId, ...extras }),
      );
    };
    const prepare = (action: 'start_packing' | 'ready_for_pickup') =>
      transitionSellerFulfillment(db, {
        actorId: 'registered-owner',
        sellerId: 'registered',
        orderId: f.orderId,
        note: 'Prepare the fictional item.',
        requestId: crypto.randomUUID(),
        action,
        itemIds: [String(f.rows[0].id)],
        ...(action === 'ready_for_pickup'
          ? { packedParcelWeightGrams: 410 }
          : {}),
        now: f.releasedAt,
      });
    return {
      ...f,
      read,
      send,
      station,
      drill,
      payload,
      receive,
      step,
      prepare,
      setup,
    };
  } catch (error) {
    f.dispose();
    throw error;
  }
}
