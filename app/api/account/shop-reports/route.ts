import { env } from 'cloudflare:workers';
import { signInPath } from '@/app/auth';
import { accountReply, shopAction } from '@/lib/account/shop-action-route';
import { getCustomerReadContext } from '@/lib/auth/customer';
import { showControl } from '@/lib/control-centre/access';
import { requireDatabase } from '@/lib/db/d1';
import { getPublicMakerProfile } from '@/lib/db/repositories/customers';
import { validShopId } from '@/lib/sellers/shop-following';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const shop = params.get('shop');
  const db = requireDatabase(env as { DB?: D1Database });
  if (
    params.size !== 1 ||
    !validShopId(shop) ||
    !(await showControl(db, 'shopReports', shop)) ||
    (await getPublicMakerProfile(db, shop))?.id !== shop
  )
    return accountReply(
      { error: 'Shop reports are unavailable. Contact support for help.' },
      404,
    );
  const { customer, authenticated } = await getCustomerReadContext();
  if (!authenticated)
    return accountReply({
      signIn: signInPath(
        '/makers/' + encodeURIComponent(shop) + '#report-shop',
      ),
    });
  if (
    !customer ||
    (await db
      .prepare('SELECT 1 FROM seller_profiles WHERE id=? AND user_id=?')
      .bind(shop, customer.userId)
      .first())
  )
    return accountReply(
      { error: 'Use a customer account to report someone else’s shop.' },
      403,
    );
  return accountReply({ actor: customer.userId });
}

export function POST(request: Request) {
  return shopAction(request, 'report');
}
