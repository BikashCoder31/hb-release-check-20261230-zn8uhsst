import type {DocumentChangeCase,DocumentEvidence} from './document-workspace';

export const documentHistoryWords = {
  'seller.document.verified':'Checked a document',
  'seller.document.withdrawn':'Removed a document from review',
  'seller.document.rejected':'Declined a document',
  'seller.document.correction_requested':'Asked for a corrected document',
  'seller.document.change_requested':'Asked for a document change',
  'seller.document.change_reviewed':'Reviewed the document change',
  'seller.document.correction_submitted':'Sent the corrected document',
  'seller.document.replacement_submitted':'Sent a replacement document',
};

export function describeDocumentAction(action: string) {
  return Object.hasOwn(documentHistoryWords, action)
    ? documentHistoryWords[action as keyof typeof documentHistoryWords]
    : 'Updated a document';
}

export function documentChangeState(request:DocumentChangeCase,documents:readonly DocumentEvidence[]) {
  const replacement=documents.find(document=>document.id===request.replacementId);
  if(request.status==='submitted') return 'Request awaiting review';
  if(request.status==='rejected') return 'Rejected — review the recorded reason';
  if(request.status==='approved') return replacement?'Correction requested — upload the permitted replacement':'Permission granted — upload the replacement';
  return replacement?.status==='verified'?'Replacement verified':replacement?.status==='rejected'?'Replacement rejected':'Replacement awaiting verification';
}
