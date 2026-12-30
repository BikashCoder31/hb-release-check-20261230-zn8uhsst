import { readControl, showControl } from '../control-centre/access';
import { digestFormRequest } from '../forms/submission';
import { commandReceipt, type CommandContext } from '../workflows/contracts';
import { CategoryContractError } from './category-contracts';
import { intakeFormContextInput } from './intake-form-context';
import { uploadProductIntakeMedia } from './intake-media';
import { getProductWorkspace, saveProductWorkspace } from './intake-workspace';
import { offerGuard } from './offer-support';
import { chartPhoto, chartPrefix, productPhotos } from './size-chart';
import { chartPaused } from './size-chart-policy';

export interface SavedSizeGuide {
  productId: string;
  versionId: string;
  name: string;
  guide: string;
  dimensions: string;
  chartId: string | null;
}

const source = `FROM products p JOIN seller_profiles s ON s.id=p.seller_id
  JOIN users u ON u.id=s.user_id
  JOIN product_publication_heads h ON h.product_id=p.id
  JOIN product_publication_decisions approved ON approved.id=h.current_publication_id
  WHERE s.id=? AND u.id=? AND u.status='active' AND s.status='approved' AND p.status='published'
    AND EXISTS(SELECT 1 FROM user_roles r WHERE r.user_id=u.id AND r.role='seller')
    AND NOT EXISTS(SELECT 1 FROM product_deletions deleted WHERE deleted.product_id=p.id)`;

// Only the current approved facts can be a template. Never inspect a newer
// private draft or expose its attachments through this list.
function guideFields(db: D1Database, images: boolean) {
  const maria = (db as D1Database & {dialect?:string}).dialect === 'mariadb';
  function fact(key: 'sizeGuide'|'dimensions') {
    const value = `json_extract(approved.public_json,'$.details.${key}')`;
    return `COALESCE(${maria ? 'JSON_UNQUOTE('+value+')' : value},'')`;
  }
  const photo = images ? `(SELECT m.media_id FROM product_publication_media m
    WHERE m.version_id=h.current_version_id AND substr(m.media_id,1,${chartPrefix.length})='${chartPrefix}' LIMIT 1)` : 'NULL';
  return `SELECT p.id AS productId,h.current_version_id AS versionId,p.name_en AS name,
    ${fact('sizeGuide')} AS guide,${fact('dimensions')} AS dimensions,${photo} AS chartId ${source}`;
}

export async function sellerSizeGuides(db: D1Database, actorId: string, sellerId: string, search='') {
  if (!(await showControl(db,'sizeGuideLibrary',sellerId))) return [];
  const fields = guideFields(db,await showControl(db,'sizeChartImages',sellerId));
  return (await db.prepare(`SELECT * FROM (${fields}) available
    WHERE (guide<>'' OR dimensions<>'' OR chartId IS NOT NULL) AND INSTR(lower(name),lower(?))>0
    ORDER BY name,productId LIMIT 31`).bind(sellerId,actorId,search.trim()).all<SavedSizeGuide>()).results;
}

interface CopyGuide {
  draftId: string;
  productId: string;
  versionId: string;
  copyText: boolean;
  copyChart: boolean;
}

export async function copyApprovedSizeGuide(
  db:D1Database, ctx:CommandContext, sellerId:string, input:CopyGuide,
  bucket?:Pick<R2Bucket,'get'|'head'|'put'>,
) {
  const work=await getProductWorkspace(db,ctx.actorId,input.draftId);
  if(work.sellerId!==sellerId || work.putAside) throw new CategoryContractError('Open a current draft from this shop.',403);
  const event={action:'product.guide.copied',subjectType:'product_intake',subjectId:work.id};
  const receipt=await commandReceipt(db,ctx,event,{sellerId,...input});
  type Saved=Awaited<ReturnType<typeof saveProductWorkspace>>;
  if(receipt.replayed) return receipt.result as Saved;
  if(String(work.revision)!==ctx.expectedRevision) throw new CategoryContractError('This draft changed. Check the saved version first.');
  const access=await readControl(db,'sizeGuideLibrary',sellerId);
  if(!access.enabled) throw new CategoryContractError('Copying size guides is off for this shop. You can still enter measurements.');
  const values=[sellerId,ctx.actorId,input.productId,input.versionId];
  const exact=` AND p.id=? AND h.current_version_id=?`;
  const template=await db.prepare(guideFields(db,input.copyChart)+exact).bind(...values).first<SavedSizeGuide>();
  if(!template) throw new CategoryContractError('This guide changed or is unavailable. Choose a guide from this shop again.');
  if(!input.copyText&&!input.copyChart || input.copyText&&!template.guide&&!template.dimensions ||
    input.copyChart&&!template.chartId) throw new CategoryContractError('Choose a saved chart or written measurements.',400);
  const guards=()=>[
    ...access.guards(),
    ...offerGuard(db,`EXISTS(SELECT 1 ${source}${exact})`,values),
    ...offerGuard(db,'EXISTS(SELECT 1 FROM product_intake_drafts WHERE id=? AND seller_id=? AND owner_id=? AND revision=?)',
      [work.id,sellerId,ctx.actorId,work.revision]),
  ];
  let mediaIds=work.mediaIds;
  const removedMediaIds=[...work.removedMediaIds??[]];
  if(input.copyChart && template.chartId) {
    if(!(await showControl(db,'sizeChartImages',sellerId))) throw new CategoryContractError(chartPaused);
    const file=await db.prepare(`SELECT f.object_key AS storage,f.mime_type AS mime,f.size_bytes AS bytes,f.content_digest AS digest
      FROM product_intake_media f JOIN product_media p ON p.id=f.id AND p.product_id=?
      WHERE f.id=? AND f.owner_id=? AND f.state='ready'`)
      .bind(input.productId,template.chartId,ctx.actorId).first<{storage:string;mime:string;bytes:number;digest:string}>();
    if(!file||file.bytes>5242880||!file.mime.startsWith('image/')) throw new CategoryContractError('Choose a guide with an available photo.');
    const object=await bucket?.get(file.storage);
    if(!bucket||!object||object.size!==file.bytes) throw new CategoryContractError('The photo could not be read. Try again.',503);
    const bytes=await object.arrayBuffer();
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),byte=>byte.toString(16).padStart(2,'0')).join('');
    if(digest!==file.digest) throw new CategoryContractError('The chart changed. Ask the team to check the original photo.');
    // A new immutable object belongs to the destination. Later changes to
    // either listing cannot withdraw the other one's approved photo.
    const saved=await uploadProductIntakeMedia(db,bucket,{...ctx,requestId:await digestFormRequest(['guide-photo',ctx.requestId])},
      {draftId:work.id,sizeChart:true,file:new File([bytes],'size-chart.'+file.mime.split('/')[1],{type:file.mime})},guards);
    const old=chartPhoto(mediaIds);
    if(old) removedMediaIds.push(old);
    mediaIds=[...productPhotos(mediaIds),saved.id];
  }
  const answers={...work.answers};
  if(input.copyText && template.guide) answers.sizeGuide=template.guide;
  if(input.copyText && template.dimensions) answers.dimensions=template.dimensions;
  const form=work.formContext;
  try {
    return await saveProductWorkspace(db,{...ctx,requestId:await digestFormRequest(['guide-save',ctx.requestId])},
      {draftId:work.id,sellerId,categoryId:work.categoryId,answers,offers:work.offers,privateReview:work.privateReview,
        mediaIds,removedMediaIds,formContext:intakeFormContextInput(form)},
      result=>[...guards(),receipt.insert(result)]);
  } catch(error) {
    const retry=await commandReceipt(db,ctx,event,{sellerId,...input});
    if(retry.replayed) return retry.result as Saved;
    throw error;
  }
}
