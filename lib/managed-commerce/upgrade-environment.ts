import type { SellerProofBindings } from '../sellers/proof-storage';
import { env } from 'cloudflare:workers';
import { resolveRuntimeEnvironment } from '../staging/environment';

// A missing runtime marker must never opt a local process into conversions.
export function conversionRuntime(environment = upgradeEnvironment()) {
  const bindings = env as unknown as {
    HASTABAZAAR_RUNTIME_ENV?: string;
    APP_ORIGIN?: string;
  };
  return (
    bindings.HASTABAZAAR_RUNTIME_ENV === 'production' &&
    environment.kind === 'production' &&
    !environment.simulationAllowed &&
    environment.recordLabel === null &&
    /^https:\/\/(www\.)?hastabazaar\.com\/?$/.test(bindings.APP_ORIGIN ?? '')
  );
}
export function upgradeEnvironment() {
  const bindings = env as unknown as {
    HASTABAZAAR_RUNTIME_ENV?: string;
    APP_ORIGIN?: string;
  };
  return resolveRuntimeEnvironment({
    runtimeEnvironment: bindings.HASTABAZAAR_RUNTIME_ENV,
    nodeEnvironment: process.env.NODE_ENV,
    appOrigin: bindings.APP_ORIGIN,
  });
}

export const conversionStorage = () => env as unknown as SellerProofBindings;
