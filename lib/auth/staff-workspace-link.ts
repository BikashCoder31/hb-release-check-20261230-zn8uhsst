import { readControl } from '../control-centre/access';

export type StaffShortcut = 'Admin dashboard' | 'Back to Super Admin';

// This lookup never accepts an invitation or grants access. Only the link label
// crosses the client boundary. The workspace enforces the current permissions.
export async function readStaffShortcut(
  db: D1Database | undefined,
  subject: string | undefined,
): Promise<StaffShortcut | null> {
  if (!subject || !db) return null;
  try {
    const staff = await db
      .prepare(`SELECT r.role, u.auth_subject AS subject
      FROM users u JOIN user_roles r ON r.user_id = u.id
      WHERE u.auth_subject=? AND u.status='active' AND r.role IN ('admin','super_admin')
      ORDER BY CASE r.role WHEN 'super_admin' THEN 0 ELSE 1 END LIMIT 1`)
      .bind(subject)
      .first<{ role: string; subject: string }>();
    if (
      !staff ||
      staff.subject !== subject ||
      !['admin', 'super_admin'].includes(staff.role)
    )
      return null;
    if (!(await readControl(db, 'staffShortcuts')).enabled) return null;
    return staff.role === 'super_admin'
      ? 'Back to Super Admin'
      : 'Admin dashboard';
  } catch {
    // A temporary failure of optional navigation must not block shopping.
    return null;
  }
}
