import { env } from 'cloudflare:workers';
import { cache } from 'react';
import { getAuthenticatedUser } from '@/app/auth';
import { readStaffNavigation } from '@/lib/auth/staff-workspace-link';

// Share the header and footer's decision within this render only. Navigation
// never creates a customer role. Each destination still checks its own access.
export const storefrontSubject = cache(async () => (await getAuthenticatedUser())?.userId);

export const storefrontStaff = cache((subject: string | undefined) => {
  const db = (env as unknown as { DB?: D1Database }).DB;
  return readStaffNavigation(db, subject);
});
