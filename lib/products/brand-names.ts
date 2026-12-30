export type BrandGroup = {name:string;aliases:string[];hidden:boolean};
export type BrandDirectory = {revision:string|null;groups:BrandGroup[]};

export const maxBrandLength = 160;
export function validBrandLabel(value: unknown): value is string {
  return typeof value === 'string' && value.length <= maxBrandLength &&
    Boolean(value.trim()) && !/[<>\p{Cc}]/u.test(value);
}

export const brandKey=(name:string)=>name.normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase();
export function visibleBrand(raw:unknown, names:readonly BrandGroup[]|null):string {
  if(typeof raw!=='string'||!raw.trim()||names===null)return '';
  const key=brandKey(raw);
  if(key==='unbranded')return 'Unbranded';
  const group=names.find(entry=>brandKey(entry.name)===key||entry.aliases.some(alias=>brandKey(alias)===key));
  return group?.hidden?'':group?.name??raw.trim();
}

export type BrandDecision = 'approve'|'hide'|'restore'|'merge'|'separate';

export function checkedBrand(name:unknown) {
  if(!validBrandLabel(name)||brandKey(name)==='unbranded')
    throw new RangeError(`Choose a brand name up to ${maxBrandLength} characters. No brand stays separate.`);
  return name.trim().replace(/\s+/gu,' ');
}

// One flat group per name. Moving an entire group also moves its aliases.
// No chains, circular redirects, or edits to historical product snapshots.
export function reviseBrands(groups:BrandGroup[], action:BrandDecision, source:string, target?:string) {
  const next=structuredClone(groups);
  const name=checkedBrand(source), key=brandKey(name);
  const find=(value:string)=>next.find(row=>[row.name,...row.aliases].some(label=>brandKey(label)===brandKey(value)));
  const current=find(name);
  if(action==='separate'){
    if(!current||brandKey(current.name)===key)throw new RangeError('Choose an alternate spelling to separate.');
    current.aliases=current.aliases.filter(alias=>brandKey(alias)!==key);
    next.push({name,aliases:[],hidden:current.hidden});
    return next;
  }
  if(current&&brandKey(current.name)!==key) throw new RangeError('This name belongs to another brand. Separate the spelling first.');
  if(action==='merge'){
    const to=checkedBrand(target);
    const kept=find(to);
    if(key===brandKey(to)||kept&&current===kept) throw new RangeError('Choose two different brand names.');
    if(kept?.hidden||current?.hidden) throw new RangeError('Restore a hidden name before grouping it.');
    const destination=kept??{name:to,aliases:[],hidden:false};
    destination.aliases.push(current?.name??name,...current?.aliases??[]);
    if(!kept)next.push(destination);
    return next.filter(group=>group!==current);
  }
  if(!['approve','hide','restore'].includes(action)) throw new RangeError('Choose a supported brand change.');
  if(action==='restore'&&!current?.hidden||action==='approve'&&current?.hidden) throw new RangeError('Check whether this brand is hidden.');
  if(current){current.hidden=action==='hide';if(action==='approve')current.name=name;}
  else next.push({name,aliases:[],hidden:action==='hide'});
  return next;
}
