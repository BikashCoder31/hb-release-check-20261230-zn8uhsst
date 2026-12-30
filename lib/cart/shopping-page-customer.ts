import { redirect } from 'next/navigation';

import { CustomerAuthorizationError, getCustomerUser } from '@/lib/auth/customer';

// Cart and checkout allow guests. A signed-in account denied shopping access
// must see the account guidance before either page reads customer data.
export async function getShoppingPageCustomer() {
  try {
    return await getCustomerUser();
  } catch (error) {
    if (error instanceof CustomerAuthorizationError && error.status === 403) {
      redirect('/account-access-denied');
    }
    throw error;
  }
}
