import { colourSelectionSql } from './product-search';
import { isOfferLabel } from '../products/offer-contracts';

export function sizeChoices(raw: readonly string[] | undefined) {
  const choices = [...new Set((raw ?? []).map(label => label.trim()))];
  if (choices.length > 100 || choices.some(label => !isOfferLabel(label))) {
    throw new RangeError('Choose up to 100 sizes from the list.');
  }
  return choices;
}

// Match exact option identities on the published offer. Never infer a size
// from the chart, pack count, a removed option, or a description.
export function sizeOptionsSql(db: D1Database, selected: boolean) {
  const maria = (db as D1Database & {dialect?:string}).dialect === 'mariadb';
  const axes = maria
    ? `CROSS JOIN JSON_TABLE(v.matrix_json,'$.axes[*]' COLUMNS(
         axisId VARCHAR(160) PATH '$.id', axisLabel VARCHAR(160) PATH '$.label',
         NESTED PATH '$.values[*]' COLUMNS(valueId VARCHAR(160) PATH '$.id', valueLabel VARCHAR(160) PATH '$.label')
       )) size_values`
    : `CROSS JOIN json_each(v.matrix_json,'$.axes') size_axis
       CROSS JOIN json_each(size_axis.value,'$.values') size_values`;
  const axis = maria ? 'size_values.axisId' : "json_extract(size_axis.value,'$.id')";
  const name = maria ? 'size_values.axisLabel' : "json_extract(size_axis.value,'$.label')";
  const choice = maria ? 'size_values.valueId' : "json_extract(size_values.value,'$.id')";
  const label = maria ? 'TRIM(size_values.valueLabel)' : "TRIM(json_extract(size_values.value,'$.label'))";
  const sizes = maria ? "SELECT picked FROM JSON_TABLE(?, '$[*]' COLUMNS(picked VARCHAR(160) PATH '$')) requested_sizes"
    : 'SELECT value FROM json_each(?)';
  const normalized = `LOWER(TRIM(${name}))`;
  const padded = maria ? `CONCAT(' ',${normalized},' ')` : `(' ' || ${normalized} || ' ')`;
  return `size_options AS (
    SELECT h.product_id,search_offer.offer_id,${label} AS size_label
    FROM product_offer_heads h
    JOIN product_offer_versions v ON v.id=h.current_version_id AND v.product_id=h.product_id
    JOIN product_offer_current search_offer ON search_offer.product_id=h.product_id AND search_offer.version_id=h.current_version_id
    ${axes}
    WHERE h.inventory_mapped=1 AND ${normalized}<>'pack size' AND INSTR(${padded},' size ')>0
      AND ${maria?'BINARY ':''}${colourSelectionSql(db,'search_offer',axis)}=${choice}
      ${selected?`AND ${maria?'BINARY ':''}${label} IN (${sizes})`:''}
  )`;
}
