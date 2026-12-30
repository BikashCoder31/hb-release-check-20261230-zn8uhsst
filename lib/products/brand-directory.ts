import { readControl } from '../control-centre/access';
import { staffMutationGuard } from '../db/repositories/staff-mutation-guard';
import { commandReceipt } from '../workflows/contracts';
import { offerGuard } from './offer-support';
import { brandKey, checkedBrand, reviseBrands, visibleBrand, type BrandDirectory, type BrandDecision } from './brand-names';

const key='catalogue:brandNames';
const action='product.brand.reviewed';
export class BrandConflict extends Error {}
const stale='The brand list changed. Refresh it and check the names again.';

async function readDirectory(db:D1Database) {
  const row=await db.prepare('SELECT value FROM marketplace_settings WHERE `key`=?').bind(key).first<{value:string}>();
  const data:BrandDirectory=row?JSON.parse(row.value):{revision:null,groups:[]};
  if(!Array.isArray(data.groups)||row&&typeof data.revision!=='string')throw new BrandConflict('Check the saved brand list.');
  return {data,raw:row?.value??null};
}

export async function currentBrandNames(db:D1Database){
  try {return (await readDirectory(db)).data.groups;}
  catch{return null;} // Do not expose hidden names during a read failure.
}

export function brandSql(db:D1Database) {
  const json="json_extract(brand_decision.public_json,'$.details.brand')";
  const value=(db as D1Database & {dialect?:string}).dialect==='mariadb'?'JSON_UNQUOTE('+json+')':json;
  return `(SELECT ${value} FROM product_publication_heads brand_head JOIN product_publication_decisions brand_decision
    ON brand_decision.id=brand_head.current_publication_id WHERE brand_head.product_id=products.id)`;
}

async function publishedNames(db:D1Database) {
  const distinct=(db as D1Database & {dialect?:string}).dialect==='mariadb'?'BINARY ':'';
  return (await db.prepare(`SELECT raw,COUNT(*) AS total FROM (SELECT ${brandSql(db)} AS raw
    FROM products WHERE products.status='published'
    AND NOT EXISTS(SELECT 1 FROM product_deletions x WHERE x.product_id=products.id)) brands
    WHERE raw IS NOT NULL AND raw<>'' GROUP BY ${distinct}raw,raw ORDER BY raw`).all<{raw:string;total:number}>()).results;
}

export async function currentFilterBrands(db:D1Database,labels:readonly string[]) {
  if(!labels.length)return [];
  const names=await currentBrandNames(db);
  // Keep an unavailable selection so a stale link cannot broaden a search.
  return [...new Set(labels.map(label=>visibleBrand(label,names)||label))];
}

export async function brandSelection(db:D1Database, labels:readonly string[]) {
  const names=await currentBrandNames(db);
  const requested=new Set(labels.map(label=>visibleBrand(label,names)).filter(Boolean).map(brandKey));
  if(!requested.size)return [];
  return (await publishedNames(db)).filter(row=>{
    const resolved=visibleBrand(row.raw,names);
    return resolved&&requested.has(brandKey(resolved));
  }).map(row=>row.raw);
}

export async function brandPanel(db:D1Database) {
  const [access,{data},published,history]=await Promise.all([
    readControl(db,'brandManagement'), readDirectory(db),publishedNames(db),
    db.prepare(`SELECT a.created_at AS at,a.reason,a.command_result_json AS result,u.display_name AS actor
      FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_id WHERE a.action=? ORDER BY a.created_at DESC,a.id DESC LIMIT 40`)
      .bind(action).all<{at:number;reason:string;actor:string|null;result:string}>(),
  ]);
  const rows=data.groups.map(group=>({...group,reviewed:true,total:0}));
  const known=new Map(rows.flatMap(row=>[row.name,...row.aliases].map(name=>[brandKey(name),row] as const)));
  for(const {raw,total} of published){
    if(typeof raw!=='string'||brandKey(raw)==='unbranded'||!raw.trim())continue;
    const match=known.get(brandKey(raw));
    if(match) match.total+=Number(total);
    else{
      const item={name:raw.trim(),reviewed:false,total:Number(total),aliases:[] as string[],hidden:false};
      known.set(brandKey(raw),item); rows.push(item);
    }
  }
  return {enabled:access.enabled,revision:data.revision,rows:rows.sort((a,b)=>Number(a.reviewed)-Number(b.reviewed)||a.name.localeCompare(b.name)),
    history:history.results.map(({at,actor,reason,result})=>({at,actor,reason,...JSON.parse(result) as {decision:BrandDecision;name:string;target:string|null}}))};
}

export async function reviewBrand(db:D1Database,actor:string,body:Record<string,unknown>,now=Date.now()){
  const auth=await staffMutationGuard(db,actor,'business_settings.manage',BrandConflict,'super_admin');
  const {requestId,revision,decision,reason}=body;
  if(Object.keys(body).some(name=>!['requestId','revision','decision','reason','name','target'].includes(name))||
    typeof requestId!=='string'||!/^[a-zA-Z0-9_-]{8,100}$/.test(requestId)||
    revision!==null&&(typeof revision!=='string'||!/^[a-zA-Z0-9_-]{8,100}$/.test(revision))||
    typeof decision!=='string'||typeof reason!=='string'||reason.trim().length<5||reason.length>300||/[<>\p{Cc}]/u.test(reason))
    throw new RangeError('Choose a brand change and explain why in 5 to 300 characters.');
  const name=checkedBrand(body.name);
  const target=decision==='merge'?checkedBrand(body.target):null;
  const event={action,subjectType:'catalogue',subjectId:'brandNames',auditReason:reason.trim()};
  const ctx={actorId:actor,requestId,expectedRevision:revision,now};
  const payload={name,target,decision,reason:reason.trim()};
  const receipt=await commandReceipt(db,ctx,event,payload);
  if(receipt.replayed)return;
  const access=await readControl(db,'brandManagement');
  if(!access.enabled) throw new BrandConflict('Brand changes are paused. Ask a Super Admin to check the Control Centre.');
  const {data,raw}=await readDirectory(db);
  if(data.revision!==revision)throw new BrandConflict(stale);
  const groups=reviseBrands(data.groups,decision as BrandDecision,name,target??undefined);
  const next={revision:crypto.randomUUID(),groups};
  const value=JSON.stringify(next);
  if(new TextEncoder().encode(value).byteLength>60000)throw new RangeError('The brand list is full. Ask the team to check storage before adding more.');
  const unchanged=raw?'EXISTS(SELECT 1 FROM marketplace_settings WHERE `key`=? AND HEX(value)=HEX(?))':
    'NOT EXISTS(SELECT 1 FROM marketplace_settings WHERE `key`=?)';
  const write=raw?db.prepare('UPDATE marketplace_settings SET value=?,updated_by=?,updated_at=? WHERE `key`=? AND HEX(value)=HEX(?)')
    .bind(value,actor,now,key,raw):db.prepare('INSERT INTO marketplace_settings(`key`,value,updated_by,updated_at) VALUES(?,?,?,?)').bind(key,value,actor,now);
  try{
    await db.batch([...auth.statements,...access.guards(),...offerGuard(db,unchanged,raw?[key,raw]:[key]),write,
      receipt.insert({decision,name,target,revision:next.revision})]);
  }catch(error){
    if((await commandReceipt(db,ctx,event,payload)).replayed)return;
    if(/guard|constraint|duplicate/i.test(String(error)))throw new BrandConflict(stale);
    throw error;
  }
}
