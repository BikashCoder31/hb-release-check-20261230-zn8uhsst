import { readControl } from '../control-centre/access';
import { unfinishedFirstBankSql } from './bank-options';
import { registrationFileKinds } from './registration-intake';
import type { RegistrationRecord } from './registration-store';

// An application can have several versions of the same kind of file. Only
// the exact, latest, unverified intake file can be withdrawn by its owner.
// A first bank submission holds payouts only. It must not lock unrelated
// application files. No hold is changed or released by this operation.
const eligible = `
  SELECT d.id, d.kind, d.status, d.review_request_id AS reviewId
  FROM seller_documents d
  JOIN seller_profiles s ON s.id=d.seller_id
  JOIN seller_participation_profiles p ON p.seller_id=s.id
  WHERE d.seller_id=? AND s.status IN ('submitted','under_review','needs_changes')
    AND p.application_stage IN ('submitted','under_review','needs_changes','changes_requested')
    AND d.status IN ('pending','rejected') AND d.protected_change_id IS NULL
    AND d.kind IN ('representative_identity','pan_certificate','business_registration','vat_certificate')
    AND NOT EXISTS (SELECT 1 FROM seller_documents other WHERE other.seller_id=d.seller_id AND other.kind=d.kind
      AND (other.status='verified' OR other.uploaded_at>d.uploaded_at OR (other.uploaded_at=d.uploaded_at AND other.id>d.id)))
    AND NOT EXISTS (SELECT 1 FROM seller_document_change_requests c WHERE c.document_id=d.id OR c.replacement_document_id=d.id)
    AND NOT EXISTS (SELECT 1 FROM seller_capability_holds h WHERE h.seller_id=d.seller_id AND h.released_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM seller_protected_change_cases c WHERE c.id=h.case_id AND c.seller_id=h.seller_id
        AND h.capability='payouts' AND ${unfinishedFirstBankSql}
        AND NOT EXISTS (SELECT 1 FROM seller_beneficiary_versions b WHERE b.seller_id=c.seller_id)))`;

type Candidate = { id:string; kind:string; status:string; reviewId:string|null };

export async function registrationWithdrawals(db:D1Database, record:RegistrationRecord, now:number) {
  const [control, candidates] = await Promise.all([
    readControl(db,'registrationWithdrawal',record.sellerId,now),
    db.prepare(eligible).bind(record.sellerId).all<Candidate>(),
  ]);
  const files = new Map<string,Candidate>();
  for (const [field,kind] of Object.entries(registrationFileKinds)) {
    const file = record.documents[field];
    const candidate = file && candidates.results.find(row=>row.id===file.id && row.kind===kind && file.kind===kind);
    if (candidate) files.set(field,candidate);
  }
  return {control,files};
}

export function withdrawalStatements(db:D1Database, sellerId:string, userId:string, file:Candidate, now:number) {
  const guard=crypto.randomUUID();
  return [
    db.prepare(`INSERT INTO operation_transaction_guards(id,valid) SELECT ?,CASE WHEN EXISTS(
      ${eligible} AND d.id=? AND d.kind=? AND d.status=? AND s.user_id=?
        AND COALESCE(d.review_request_id,'')=COALESCE(?,'')
    ) THEN 1 ELSE 0 END`).bind(guard,sellerId,file.id,file.kind,file.status,userId,file.reviewId),
    db.prepare("UPDATE seller_documents SET status='withdrawn' WHERE id=? AND seller_id=? AND status=?")
      .bind(file.id,sellerId,file.status),
    db.prepare('INSERT INTO operation_transaction_guards(id,valid) SELECT ?,CASE WHEN changes()=1 THEN 1 ELSE 0 END')
      .bind(guard+'-saved'),
    db.prepare(`INSERT INTO audit_logs(id,actor_id,action,subject_type,subject_id,reason,previous_json,next_json,created_at)
      VALUES (?,?,'seller.document.withdrawn','seller_document',?,'Seller removed this file from the application.',?,?,?)`)
      .bind(crypto.randomUUID(),userId,file.id,JSON.stringify({status:file.status}),JSON.stringify({status:'withdrawn'}),now),
    db.prepare('DELETE FROM operation_transaction_guards WHERE id IN (?,?)').bind(guard,guard+'-saved'),
  ];
}
