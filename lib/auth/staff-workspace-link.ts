import { showControl } from '../control-centre/access';

export type StaffShortcut = 'Admin dashboard' | 'Back to Super Admin';

type StaffNavigation = { staffLabel: StaffShortcut | null; staffOnly: boolean };

// A staff account can also be a customer. The optional Admin link is a
// presentation preference, never evidence of either permission.
export async function readStaffNavigation(
  db: D1Database | undefined,
  subject: string | undefined,
): Promise<StaffNavigation> {
  const ordinary = { staffLabel: null, staffOnly: false };
  if (!subject || !db) return ordinary;
  try {
    const staff = await db
      .prepare(`SELECT r.role, u.auth_subject AS subject,
        EXISTS (SELECT 1 FROM user_roles c WHERE c.user_id=u.id AND c.role='customer') AS isCustomer
      FROM users u JOIN user_roles r ON r.user_id = u.id
      WHERE u.auth_subject=? AND u.status='active' AND r.role IN ('admin','super_admin')
      ORDER BY CASE r.role WHEN 'super_admin' THEN 0 ELSE 1 END LIMIT 1`)
      .bind(subject)
      .first<{ role: string; subject: string; isCustomer: number }>();
    if (
      !staff ||
      staff.subject !== subject ||
      !['admin', 'super_admin'].includes(staff.role)
    )
      return ordinary;
    const enabled = await showControl(db, 'staffShortcuts');
    return {
      staffOnly: Number(staff.isCustomer) !== 1,
      staffLabel: !enabled ? null : staff.role === 'super_admin' ? 'Back to Super Admin' : 'Admin dashboard',
    };
  } catch {
    // A temporary failure of optional navigation must not block shopping.
    return ordinary;
  }
}

export async function readStaffShortcut(db: D1Database | undefined, subject: string | undefined) {
  return (await readStaffNavigation(db, subject)).staffLabel;
}
