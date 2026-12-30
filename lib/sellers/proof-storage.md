# Seller proof storage

Only the service owner can provision the server secret `HASTABAZAAR_PRIVATE_MEDIA_KEYS`.
Use a JSON string with this shape in the runtime secret manager.

```ts
type PrivateMediaKeys = {
  active: string
  keys: Array<{ id: string, key: string }>
}
```

Use unique labels of 1 to 32 lowercase letters, digits and hyphens, starting
with a letter or digit. Each key must be 32 independently random bytes encoded
as unpadded base64url. Keep media keys separate from account security keys,
source code, database exports and media archives. The active label must name
one entry. An empty or invalid binding blocks new proof writes.

## Rollout and recovery

1. Deploy the compatible readers to all instances first. Confirm that a
   synthetic original, its metadata and an older plain file can be restored
   and opened by an authorized reviewer. Keep the older keys available for
   every retained backup.
2. Set the same secret on all instances. New seller registration documents,
   corrections, bank and identity proofs, transition documents and registration
   draft originals use authenticated encryption. Other media and database
   fields are outside this scope. The original records stay unchanged.
3. To rotate, add a fresh label and key everywhere before changing the active
   label. Retain the old labels with their original keys. Copy raw bytes and
   storage metadata together during backup and restore.
4. For a missing or damaged key, pause uploads and restore the correct secret.
   Keep compatible readers. Removing the binding blocks new hosted uploads
   and leaves protected originals unreadable. Existing encrypted references
   always require successful authentication, including the payout metadata.

The code provisions no service key. Only isolated tests and checked local simulations
can write the older format when no secret exists. An empty, invalid or reused
key stops uploads even there. A recovery binding on its own also stops
uploads. Production, native staging and unknown runtimes
stop new proof uploads if the secret is missing. Check the Super Admin preview
for the current upload state and recent staff views. Staff opening an original
must still have access and the service must record the view before sending it.

Older plain records stay in use until an authorized switch. Converting
historical files requires separate approval and a tested recovery plan.

## Hosted staging

The hosting owner installs the separately reviewed [staging gateway](../../docs/github-delivery.md#deployment-guarantees)
before adding either media binding. Its bundle includes the same key checks
as the app. Keep each staging binding identical in the protected Passenger
environment and the gateway's owner-only `runtime.json`. Use separate staging
keys. Keep automatic deployment off during setup.

| Phase | Required setup |
| --- | --- |
| Install readers | A new installation can omit both bindings. New proof uploads stay blocked. Keep existing keys on an installation that already has protected files. |
| Accept new proofs | Set `HASTABAZAAR_PRIVATE_MEDIA_KEYS` on every worker. Test a made-up upload, an authorized review and the access history before accepting seller files. |
| Test recovery | Temporarily add `HASTABAZAAR_PRIVATE_MEDIA_RECOVERY_KEYS` from the independent backup. The active label and all current and older keys must match. After the test, pause maintenance and remove only the recovery binding in both places. |

An accepted runtime and a healthy release cannot prove the private storage
can save and reopen a file. The native database recovery rehearsal checks
account keys and sample media separately. It does not recover the seller
proof key set. Keep an independent backup of each retained media key and
verify the restored file, metadata and audit history together.

## Super Admin setup and checks

In the checked local preview, choose **Practice recovery** on **Protect older
documents**. This works even when copying is off. It encrypts a made-up file
and its details, changes keys, restores the older copy in memory and makes a
new protected copy. It checks that a missing key and a damaged copy each stop
the read. The exercise uses temporary keys. It never touches the configured
media or key sets, changes settings or records a successful service test.
Real backup checks and approval still take place separately.

Open **Protect older documents** at `/admin/proof-maintenance`. The setup
summary is available while maintenance is paused. It checks whether private
storage is configured and whether both key sets contain the same current
key and all the same older entries. It opens no seller files, contacts no
storage service and writes no recovery result. Opening the document list
still records a staff access event.

The list counts submitted documents across all pages. Each is counted once
as older and still in use, protected and in use, or needing storage review.
The count of plain originals also includes those kept after a switch.
Open requests appear first, including expired requests that can be cancelled.
These counts use records alone. They cannot prove that a file will open.

| What staff see | What to do |
| --- | --- |
| Current keys need setup | Ask the service owner to restore the complete live set. Keep uploads paused until new proofs can be protected. |
| Backup needed or keys differ | Ask the service owner to restore the independent backup and check both the current and older entries. |
| Private storage unavailable | Ask the service owner to check the private media binding on every worker. A configured binding alone cannot establish that the service is reachable. |
| A copy is waiting | Check the document number and source. You can approve your own request within 30 minutes. An expired request must be cancelled before you start again. |
| A fresh test is needed | Enable the tool and choose **Test recovery**. Only this test and the copy steps create new recovery evidence. |
| A document needs storage review | Keep the originals. Ask the service owner to check that the media, metadata, activation and approval history came from the same snapshot. Other documents can still be reviewed. |

The last successful test time is shown in Nepal time. It has no fixed
expiry. A matched receipt contains protected sample data for each key.
The server checks those samples against the supplied keys when showing
readiness. A changed active key, changed older entry or changed set needs
a new test. Older receipts with only a key count can show a date but cannot
establish readiness. A successful sample cannot establish the origin of
the backup, confirm every file is readable or detect a key missing from
both sets. Copy requests and approvals repeat the checks independently.

## Older submitted documents

This operation is global and off by default. It covers submitted seller
documents, including superseded proofs. Temporary registration drafts retain
their existing storage and expiry rules. It does not rewrite a document row,
its review status, a previous receipt or a blob.

1. Install readers that understand approved copies on every worker first.
   Back up the database, including the complete audit history, and the
   private media with its metadata as one recoverable snapshot. A snapshot
   from before an approval cannot describe that approval. Keep these records
   for the lifetime of the related files. Do not roll back to an older reader
   after switching a document.
2. The service owner restores the complete key ring from an independent
   backup to a separate server secret called
   `HASTABAZAAR_PRIVATE_MEDIA_RECOVERY_KEYS`. Use the same
   `PrivateMediaKeys` type, active label and all retained entries. Never send
   a key through a form or paste one into a report. The check can prove the
   restored keys work. The owner must verify where the backup came from.
3. A Super Admin enables **Protect older documents** in the Control Centre.
   Review the change there and confirm its start time in Nepal. Open
   `/admin/proof-maintenance` and choose **Test recovery**. Each key must
   open a fresh sample encrypted by its live counterpart. This test opens
   no seller files. Inventory counts come from stored references and do
   not assert file integrity.
4. Request one copy. Check the document number and source. Choose **Approve and switch**
   within 30 minutes. You can do both steps yourself, even if other Super Admins
   are available. Each step needs your current password and confirmation.
   The history records who performed each step. The server checks
   the paired request receipt, file bytes, submitted metadata, both key rings, permissions and
   the active control before switching. It writes a new private object
   with the active key and verifies it using both sets of keys.
   A changed or expired request can be cancelled and submitted again.
   If an earlier protected copy or original names a missing key, the
   service owner must restore that key first. The check covers approved
   files for this document. Keep separate records for retained backups.
   Match the shortened document number in the recent changes list before
   retrying an interrupted request.
5. For rotation, make a new request after the active label changes.
   If the selected file is damaged, use **Recover an older file** to choose
   the retained original or the previous protected copy. It must match the
   approved content. Recovery makes another encrypted copy and needs the
   same separate confirmation. If a key is lost, the service owner must
   restore it from backup first. The tool cannot reconstruct lost keys.
6. Pause maintenance and remove the temporary recovery binding after the
   checks. Ordinary reads use the live ring regardless of the switch.
   To stop a pending request during a pause, refresh the list, choose
   **Cancel request** and confirm with your password. This closes the
   request without needing keys. It leaves the file
   in use unchanged. A paused request cannot be approved after restarting.
   A missing selected copy, damaged authentication tag or incomplete
   activation pair stops access. Restore a consistent snapshot before
   trying again. There is no automatic fallback to an older file.

The original keeps its existing protection. **Retained plain originals
remain plain in storage.** Restrict storage and backup access accordingly.
A `proof.copy_started` event reserves the new object ID before writing.
If verification or a final transaction guard fails, that private candidate
can remain unselected. Compare its event ID with the `copy` references in
`proof.activated.saved` before any manual review. No automated cleanup runs.

The isolated rehearsal uses temporary in-memory records, sample bytes,
sample keys and simulated file storage. It needs no deployed secret or site.

```sh
node --import ./scripts/testing/legacy-d1-fixture-migrations.mjs --import tsx --test tests/proof-maintenance.test.ts tests/proof-maintenance-browser.test.ts
```
