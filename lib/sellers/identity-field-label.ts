import { governmentIdLabel, governmentIdTypes } from './managed-identity';

const fieldNames = new Map<string, string>([
  ['legalName', 'Legal name'],
  ['representativeName', 'Name of the person applying'],
  ['taxRegistrationNumber', 'Business PAN or VAT number'],
  ['personalPan', 'Personal PAN number'],
  ['governmentIdType', 'Type of government ID'],
  ['governmentIdDescription', 'Government ID number'],
  ['registrationAuthority', 'Office that registered your business'],
  ['registrationNumber', 'Business registration number'],
  ['representative_identity', 'Government ID file'],
  ['pan_certificate', 'PAN certificate'],
  ['business_registration', 'Business registration certificate'],
  ...governmentIdTypes.map(type => [type, governmentIdLabel(type)] as const),
]);

export function identityFieldLabel(name: string) {
  return fieldNames.get(name) ?? name.replace(/([A-Z])/g, ' $1').replaceAll('_', ' ');
}
