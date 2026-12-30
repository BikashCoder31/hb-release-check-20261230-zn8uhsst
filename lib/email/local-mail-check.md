# Check a sample email

As a Super Admin with permission to manage business settings, open **Settings → Control Centre → Check setup → [Service checks](http://localhost:3018/admin/control-centre/service-checks)**. Find Email and run the check. It runs once when you ask. Opening the page does not send or queue mail.

The check makes a sample staff notice for a fictional inbox. It checks the subject, recipient, plain text, HTML and local capture receipt. It also checks that special characters display safely. Only the result and time reach the page. The sample stays in memory for that request. It makes no file, writes no message history and changes no account, shop, order or pending delivery.

| Result | What to do |
| --- | --- |
| Passed | The template and local capture worked. Live delivery, the mail queue and storage on disk still need separate checks. |
| Blocked | Use the checked local preview. Keep mail capture, simulated payments and the local test domain. Never add a real address or mail key. |
| Failed | Try again. Each run uses a fresh inbox. If it fails again, ask the developer to check the staff notice and local capture format. |

The check requires the local development launcher at `http://localhost:3018`. It has no schedule or shop setting. It never uses a live sender. The local result does not change the saved email service status.

Run the isolated checks from the active project folder.

```sh
node --import tsx --test tests/local-mail-check.test.ts tests/local-preview-bindings.test.ts
```
