import type { PublicOfferProductFields } from './public-offers';
import { publicOrigin, recordedSource } from './truthful-presentation';

// Older imports can contain a default country that nobody actually supplied.
export const publicOriginColumns = `products.country_of_origin AS countryOfOrigin,
  products.origin_evidence_status AS originEvidenceStatus,
  CASE WHEN products.origin_evidence_status='unverified' AND products.country_of_origin<>''
    AND products.origin_evidence_reference IS NULL
    AND NOT EXISTS (SELECT 1 FROM product_legacy_observations legacy WHERE legacy.product_id=products.id)
    THEN 1 ELSE 0 END AS mayUsePublishedOrigin`;

// Keep import identifiers and evidence out of client props. Pick up a source
// listing only when the stored product actually contains its identifier.
export const cardOriginColumns = `${publicOriginColumns},
  CASE WHEN products.origin_evidence_status='unverified' AND UPPER(products.specifications) LIKE '%ASIN%'
    THEN products.specifications END AS originSpecs,
  CASE WHEN products.origin_evidence_status='unverified' AND UPPER(products.description_en) LIKE '%ASIN%'
    THEN products.description_en END AS originDescription`;

type OriginRow = PublicOfferProductFields & {
  countryOfOrigin?: string;
  originEvidenceStatus?: string;
  mayUsePublishedOrigin: number;
};

export interface CardOriginRow extends OriginRow {
  originSpecs?: string | null;
  originDescription?: string | null;
}

export function publishedOriginStatus(product: OriginRow) {
  const published = product.offerSet?.publicVersionId && product.offerSet.details?.countryOfOrigin;
  if (Number(product.mayUsePublishedOrigin) === 1 && typeof published === 'string' && published.trim() &&
      published.trim() === product.countryOfOrigin?.trim()) return 'seller_declared';
  return product.originEvidenceStatus;
}

export function withCardOrigin<T extends CardOriginRow>(row: T) {
  const { originSpecs, originDescription, countryOfOrigin, originEvidenceStatus: _status,
    mayUsePublishedOrigin: _mayUse, ...product } = row;
  const { originDisclosure } = publicOrigin(
    { countryOfOrigin, originEvidenceStatus: publishedOriginStatus(row) },
    recordedSource(originSpecs, originDescription),
  );
  return { ...product, originDisclosure };
}
