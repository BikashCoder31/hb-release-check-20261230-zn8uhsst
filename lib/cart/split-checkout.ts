import type { CustomerAddressRow } from '../db/repositories/customers';
import { hashOpaqueToken } from './session';

export type SplitChoice = { reference: string; label: string; locality: string; district: string };

// Links identify the reviewed rows and destination. They carry no contact
// details and grant no access. Resolve against the current buyer on every read.
export async function splitAddressChoices(userId: string, addresses: readonly CustomerAddressRow[]): Promise<SplitChoice[]> {
  return Promise.all(addresses.map(async a => ({
    label: a.label, locality: a.locality, district: a.district,
    reference: await hashOpaqueToken(JSON.stringify([userId, a.id, a.recipientName, a.phone, a.province, a.district,
      a.municipality, a.ward, a.locality, a.landmark, a.postalCode, a.latitude, a.longitude])),
  })));
}

export function splitReference(reference: string, selection: string) {
  return hashOpaqueToken(reference + ':' + selection);
}

export async function resolveSplitAddress(
  userId: string, addresses: readonly CustomerAddressRow[], selection: string, split: string,
) {
  const choices = await splitAddressChoices(userId, addresses);
  const references = await Promise.all(choices.map(choice => splitReference(choice.reference, selection)));
  return addresses.find((_, index) => references[index] === split);
}
