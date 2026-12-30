import assert from 'node:assert/strict';
import test from 'node:test';
import { origin } from './helpers/cancellation-fulfillment-fixture';
import { completeVersionFixture } from './helpers/complete-version-fixture';
import { verifyControlledForm } from './helpers/controlled-form-browser';
import { pendingDecisionBlock } from '../lib/admin/pending-decision';
import { showControl } from '../lib/control-centre/access';
import { getAdminWorkSummary } from '../lib/db/repositories/admin-workspace';
import { getGovernanceOverview } from '../lib/db/repositories/operations';

void test('Today follows the approval setting while a second reviewer can still decide a pending promotion on phone and desktop',
  { timeout: 180000 }, async () => {
    const api = await import('../app/api/admin/governance/route');
    await verifyControlledForm(
      'Approval Centre on Today',
      `import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { ControlCentre } from './components/admin/control-centre';
      import { ApprovalCentre } from './components/admin/approval-centre';
      import { GovernanceConsole } from './components/admin/governance-console';
      const props = window.fixtureData;
      createRoot(document.querySelector('main')).render(props.initial ? <ControlCentre {...props}/> :
        location.pathname === '/admin/governance' ?
          <div className="min-w-0 [overflow-wrap:anywhere] [&_[data-slot=tabs-list]]:h-auto [&_[data-slot=tabs-list]]:max-w-full [&_[data-slot=tabs-list]]:flex-wrap [&_[data-slot=tabs-list]]:justify-start [&_[data-slot=tabs-trigger]]:min-h-11 [&_[data-slot=tabs-trigger]]:flex-none">
            <GovernanceConsole data={props.data} actorId="reviewer" superAdmin ownDecisionBlock={props.blocked}
              initialSection={new URLSearchParams(location.search).get('view') === 'promotions' ? 'promotions' : 'rules'}/>
          </div> :
          <><h1>Today</h1>{props.visible && <ApprovalCentre approvals={props.approvals}/>}</>);`,
      async () => {
        const f = await completeVersionFixture(Date.now());
        const admin = f.roles.superAdmin;
        try {
          // Two proposals left pending from before the submitters became Super Admins.
          f.sqlite.exec("INSERT INTO user_roles(user_id,role,assigned_at) VALUES ('delegate','super_admin',2)");
          const add = f.sqlite.prepare(`INSERT INTO promotions
            (id,name_en,name_ne,placement,status,starts_at,ends_at,created_by,note,created_request_id,created_at,updated_at)
            VALUES (?,?,?,'homepage','pending_approval',?,?,?,'Fictional test placement',?,1,1)`);
          for (const [who, title] of [[admin, 'My pottery'], [f.roles.staff, 'Team pottery']]) {
            add.run(who, title, title, f.now, f.now + 86400000, who, 'submit-' + who);
          }
          return {
            db: f.db, admin, actor: admin, route: '/api/admin/governance',
            props: async () => ({
              visible: await showControl(f.db, 'approvalCentre'),
              approvals: (await getAdminWorkSummary(f.db, 'super_admin', undefined, admin)).approvals,
              blocked: pendingDecisionBlock(f.db, admin, admin),
              data: await getGovernanceOverview(f.db, 'super_admin'),
            }),
            send: api.POST,
            dispose: () => f.dispose(),
          };
        } catch (error) {
          f.dispose();
          throw error;
        }
      },
      async ({ page, switchMode, fit }) => {
        const link = page.getByRole('link', { name: /Promotion approvals/ });
        const entry = origin + '/today';
        await switchMode('paused');
        await page.goto(entry);
        await page.getByRole('heading', { name: 'Today' }).waitFor();
        assert.equal(await link.count(), 0);
        await page.goto(origin + '/admin/governance?view=promotions');
        const mine = page.getByRole('article').filter({ hasText: 'My pottery' });
        await mine.getByText(/another Super Admin/).waitFor();
        assert.equal(await mine.getByRole('button').count(), 0);
        await fit();
        await switchMode('on');
        await page.goto(entry);
        await link.waitFor();
        assert.match(await link.innerText(), /2/);
        await fit();
        await link.click();
        const other = page.getByRole('article').filter({ hasText: 'Team pottery' });
        await other.getByRole('button', { name: 'Approve placement' }).click();
        await fit();
        const saved = page.waitForResponse(response => response.url() === origin + '/api/admin/governance');
        await page.getByRole('button', { name: 'Confirm decision' }).click();
        assert.equal((await saved).status(), 200);
        await other.getByText('active', { exact: true }).waitFor();
        await mine.getByText(/another Super Admin/).waitFor();
        await page.goto(entry);
        await link.waitFor();
        assert.match(await link.innerText(), /1/);
      },
    );
  });
