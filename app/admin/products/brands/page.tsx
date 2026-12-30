import { env } from 'cloudflare:workers';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requireStaffPage } from '@/lib/auth/staff';
import { requireDatabase } from '@/lib/db/d1';
import { brandPanel } from '@/lib/products/brand-directory';
import { AdminPageTitle } from '@/components/admin/page-help';
import { BrandEditor } from '@/components/admin/brand-editor';

export const dynamic='force-dynamic';
export default async function BrandNames(){
  const staff=await requireStaffPage('/admin/products/brands','business_settings.manage');
  if(staff.role!=='super_admin')redirect('/staff-access-denied');
  const db=requireDatabase(env as {DB?:D1Database});
  return <div className="min-w-0 space-y-5">
    <AdminPageTitle><h1 className="section-title">Brand names</h1></AdminPageTitle>
    <nav aria-label="Brand settings" className="flex flex-wrap gap-4 text-sm font-semibold underline">
      <Link href="/admin/products">Review products</Link>
      <Link href="/admin/control-centre">Control Centre</Link>
    </nav>
    <BrandEditor key={staff.id} actor={staff.id} initial={await brandPanel(db)}/>
  </div>;
}
