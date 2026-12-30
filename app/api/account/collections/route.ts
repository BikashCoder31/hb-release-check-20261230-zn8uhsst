import { shopAction } from '@/lib/account/shop-action-route';

export function POST(request: Request) {
  return shopAction(request, 'collection');
}
