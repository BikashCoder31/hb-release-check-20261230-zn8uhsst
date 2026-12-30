import { env } from 'cloudflare:workers';
import { showControl } from '@/lib/control-centre/access';
import { requireDatabase } from '@/lib/db/d1';
import { getPublicMakerProfile } from '@/lib/db/repositories/customers';
import { publicUrl } from '@/lib/seo/discovery';
import { validShopId } from '@/lib/sellers/shop-following';

export const dynamic='force-dynamic';
export async function GET(request:Request){
  const headers={'Cache-Control':'no-store'};
  const params=new URL(request.url).searchParams;
  const id=params.get('shop');
  const db=requireDatabase(env as {DB?:D1Database});
  if(params.size!==1||!validShopId(id)||!(await showControl(db,'shopSharing',id))||(await getPublicMakerProfile(db,id))?.id!==id)
    return Response.json({error:'Sharing is unavailable for this shop.'},{status:404,headers});
  return Response.json({url:publicUrl('/makers/'+encodeURIComponent(id))},{headers});
}
