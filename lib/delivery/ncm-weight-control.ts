import { readControl } from '../control-centre/access';
import { ncmWeightTariff, type NcmWeightTariff } from './ncm-weight-price';

// Never infer a zero fee from missing configuration. Before the first edit,
// and when explicitly switched off, the installed tariff still applies.
export async function readNcmWeights(db: D1Database, runtime: unknown) {
  const control = await readControl(db, 'ncmWeights');
  const { rule, revision } = control.setting;
  const paused = rule.mode === 'paused';
  const tariff: NcmWeightTariff | null = control.enabled
    ? {
        includedGrams: rule.includedGrams!,
        maxGrams: rule.maxGrams!,
        extraBpsPerKg: rule.extraBpsPerKg!,
      }
    : ncmWeightTariff(runtime);
  return { paused, tariff, revision, guards: control.guards };
}

// Existing internal callers can supply a fixed limit for synthetic previews.
// A live publication rechecks the exact control at commit, even on route pricing.
export type ParcelLimit = () =>
  | number
  | undefined
  | Promise<Awaited<ReturnType<typeof readNcmWeights>> | undefined>;
