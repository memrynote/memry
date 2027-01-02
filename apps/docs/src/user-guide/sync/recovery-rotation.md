# Recovery Key

What the recovery phrase is for, where to find it, and what to do if it or a device leaks.

<!-- screenshot: recovery phrase display screen -->

## Recovery Phrase

A list of 24 words generated when you create your account. Your encryption key derives from the phrase alone. There is no password. You sign in with an email code, and each device holds its own copy of the key. The phrase is the **only way** to decrypt your data if you lose every device that holds the key.

memrynote **never stores** the recovery phrase in the cloud. It exists only where you save it.

## Where to Save It

Pick at least one of:

- **Password manager** (1Password, Bitwarden, etc.) — recommended
- **Written down** in a safe place
- **Printed** and stored physically

**Don't** screenshot it on a synced phone, email it to yourself, or paste it in a sticky note app — those defeat the purpose.

## The Phrase Is Shown Once

memrynote shows the phrase once, during account setup, on the screen "Save your recovery phrase". It cannot show the phrase again later. If the phrase cannot be loaded during setup, the screen "Couldn't load your recovery phrase" says: "Your recovery phrase is shown only once during setup and can't be retrieved later. Start over to generate a new one."

**Copy** puts the phrase on the clipboard and clears it after 30 seconds, or when you leave the phrase screen, unless you copied something else in the meantime. **Download** saves `memrynote-recovery-phrase.txt`.

## Restoring with Recovery

If you lose every device:

1. Install memrynote on a fresh device.
2. Choose **Sign in** and enter the code from your email.
3. On **Link this device**, choose **Recovery phrase**.
4. On **Enter your recovery phrase**, enter the 24 words in order, then choose **Restore access**.
5. The device derives your key from the phrase, then pulls and decrypts your vault.

The recovered device is treated as a new linked device.

### Automatic Recovery Prompt

memrynote also detects when the key stored on a device can no longer decrypt the account's data
(for example after a corrupted key migration). Instead of endless "failed to decrypt" errors, the
app signs that device out and routes you into this same recovery flow — sign in, enter your
recovery phrase, and the device re-derives the correct key and pulls everything cleanly. Data on
the server is never affected.

### If the Sign-In Times Out

The sign-in that precedes recovery is only valid for a few minutes, but going away to find your
recovery phrase no longer costs you that sign-in. When you submit the phrase after the few minutes
have passed, memrynote renews the sign-in in place — using a key it tied to this device when you
signed in — and carries straight on. You do not have to do anything, and you can take as long as
you need within a day of signing in.

If it cannot renew — the app was reinstalled again in between, the sign-in is more than a day old,
or it came from an older version that did not tie a key to the device — you are told the sign-in
timed out and asked to sign in again before entering the phrase. The phrase itself is still fine
and nothing was lost. A **Sign in again** button appears alongside the message so you can act on it
straight away, in every language memrynote supports.

### If You Can't Get Your Recovery Phrase Back

If you can still open your notes on another device, [link that device](/user-guide/sync/linking-devices)
instead of resetting. Linking restores access without deleting anything. To keep working locally
without scheduling a reset, choose **Continue offline**.

If you have no way to recover access, you can keep your account and start with an empty cloud vault.
**A reset permanently deletes all synced vaults, notes, tasks and attachments.** It does not
delete local files, cancel your subscription or change your billing history.

1. On the recovery screen, choose **Review reset options**.
2. Choose **Send verification code**. Enter the new code from your email, not the sign-in code.
   The reset code expires in 10 minutes.
3. Type `RESET` and choose **Schedule reset in 24 hours**.

Until the deadline shown in the app, choose **Cancel reset** to keep your cloud data. Successfully
recovering with your phrase or linking another device during this window also cancels the reset.
If you use an older version, update it before you recover or link. Updating alone does not
cancel the reset.

After the deadline, your devices disconnect. Wait for deletion to finish. Update older
versions of the app on each device before signing in again. Sign in on one device, save your
new recovery phrase and choose **Create new vault**. On other devices, use the new phrase
or link to that device. The old phrase no longer works.

Old vaults no longer use storage or vault slots. For example, if your plan allows
three vaults, you have all three slots available before you create your first new vault.
Local copies stay on your devices and do not upload automatically. On desktop, existing
Agent conversations stay encrypted in the old vault. The new phrase cannot open them.

On iOS and Android, open the vault picker to find downloaded copies labeled **Offline**.
The app lists only copies it verified on that device for your account before the reset.
If an older version didn't record which account a folder belonged to, the folder stays on
the device but doesn't appear in the picker.

## If You Think Your Key Leaked

If a device is lost or stolen, or someone may have seen your recovery phrase, cut off access to
your account:

- **Revoke the device.** On any other signed-in device, open the
  [Devices list](/user-guide/sync/linking-devices#revoking-a-device) and click **Revoke** on the
  lost one. A device cannot revoke itself.
- **Log out everywhere.** On [memrynote.com](/user-guide/sync/web-account#profile), **Log out
  everywhere** revokes every device and session on your account. Each device must sign in again
  afterward.
- **Protect your email account.** Signing in uses a code sent to your email (or your Google
  account), so whoever controls that account can sign in again.

**Sign Out** in [Settings → Account](/user-guide/settings#account) acts on this device only. It
stops sync here and removes this device's keys; other devices stay signed in.

### A Reset Is Not Key Rotation

memrynote cannot re-encrypt existing cloud data under a new key. Revoking a device or logging
out everywhere does not change the key. A reset deletes the cloud data instead. It cannot
protect copies someone already downloaded.

## See Also

- [How Sync Works](/user-guide/sync/how-sync-works)
- [Linking Another Device](/user-guide/sync/linking-devices)
- [Cryptography](/architecture/cryptography)
