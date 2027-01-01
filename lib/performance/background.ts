import { getEffectiveBusinessSetting } from '../db/repositories/business-settings';
import { getProductMediaObject } from '../db/repositories/products';
import { isSizeChart } from '../products/size-chart';
import { productPhotoResponse } from '../products/watermark-delivery';
import { metrics } from './metrics';
import type { SpeedOptions } from './options';
import { speedOptions } from './runtime';

const running = new WeakSet<D1Database>();
const cursors = new WeakMap<D1Database, string>();
export function quietHour(options: SpeedOptions, now: number) {
  return (
    options.photos &&
    options.background &&
    new Date(now + 345 * 60000).getUTCHours() === options.hour
  );
}

function busy(db: D1Database, settings: SpeedOptions) {
  if (metrics(db).busy > 0) return true;
  return (
    typeof process !== 'undefined' &&
    typeof process.memoryUsage === 'function' &&
    !('WebSocketPair' in globalThis) &&
    process.memoryUsage().rss >= settings.memoryMb * 1048576
  );
}

// One bounded batch per authorized health check. The cursor is only a hint.
// Restarting can revisit an entry, but the same source and policy reuse the same copy.
export async function prepareOlderPhotos(db: D1Database, bucket: R2Bucket) {
  if (running.has(db)) return;
  running.add(db);
  try {
    const options = await speedOptions(db);
    if (!quietHour(options, Date.now())) return;
    const stats = options.monitor ? metrics(db) : undefined;
    if (stats) stats.lastRun = Date.now();
    if (busy(db, options)) {
      if (stats) stats.skipped++;
      return;
    }
    const start = performance.now();
    const current = async () => {
      const live = await speedOptions(db);
      return (
        quietHour(live, Date.now()) &&
        JSON.stringify(live) === JSON.stringify(options) &&
        !busy(db, live)
      );
    };
    const { results } = await db
      .prepare(`SELECT m.id FROM product_media m JOIN products p ON p.id=m.product_id
      WHERE p.status='published' AND m.id>? AND m.mime_type IN ('image/jpeg','image/png','image/webp')
      ORDER BY m.id LIMIT ?`)
      .bind(cursors.get(db) ?? '', options.batch)
      .all<{ id: string }>();
    if (!results.length) {
      cursors.delete(db);
      return;
    }
    for (const { id } of results) {
      if (performance.now() - start >= 3000 || !(await current())) break;
      try {
        const media = await getProductMediaObject(db, id);
        if (
          !media ||
          media.productStatus !== 'published' ||
          isSizeChart(id) ||
          !['image/jpeg', 'image/png', 'image/webp'].includes(media.mimeType)
        ) {
          if (stats) stats.skipped++;
          cursors.set(db, id);
          continue;
        }
        const setting = await getEffectiveBusinessSetting(
          db,
          'product_photo_watermark',
          Date.now(),
        );
        const response = await productPhotoResponse({
          bucket,
          mediaId: id,
          objectKey: media.objectKey,
          mimeType: media.mimeType,
          policy: setting.value,
          policyVersion: setting.versionId ?? 'default',
          size: {
            width: 400,
            quality: options.quality,
            refresh: options.refresh,
          },
          stats,
          canStore: async () => {
            const item = await getProductMediaObject(db, id);
            if (
              item?.productStatus !== 'published' ||
              item.objectKey !== media.objectKey ||
              item.mimeType !== media.mimeType
            )
              return false;
            const actual = await getEffectiveBusinessSetting(
              db,
              'product_photo_watermark',
              Date.now(),
            );
            return (
              actual.versionId === setting.versionId &&
              JSON.stringify(actual.value) === JSON.stringify(setting.value) &&
              (await current())
            );
          },
        });
        await response.body?.cancel();
        if (stats) {
          if (response.ok) stats.ready++;
          else if (response.status === 404) stats.skipped++;
          else stats.failed++;
        }
      } catch {
        if (stats) stats.failed++;
      }
      cursors.set(db, id);
    }
  } finally {
    running.delete(db);
  }
}
