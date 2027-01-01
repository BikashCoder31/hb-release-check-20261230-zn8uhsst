import assert from 'node:assert/strict';

// Exercise the same restored-file controls in the local and packaged browsers.
// Other document slots may also have files, so keep both actions in this slot.
/** @param {import('playwright-core').Page} page
 * @param {'businessRegistration'|'representativeIdentity'} field
 * @param {string} filename */
export async function checkEditableRegistrationFile(page, field, filename) {
  const input = page.locator('input[type="file"][name="' + field + '"]');
  const card = page.locator('div').filter({ has: input }).last();
  await card.getByText(filename, { exact: true }).waitFor();
  const label = field === 'businessRegistration' ? 'Business registration certificate' : 'Government ID';
  for (const action of ['Replace', 'Remove']) {
    const button = card.getByRole('button', { name: new RegExp('^' + action + ' file for ' + label + '\\b') });
    await button.waitFor();
    assert.ok(await button.isEnabled(), action + ' should be available on the restored draft');
  }
}
