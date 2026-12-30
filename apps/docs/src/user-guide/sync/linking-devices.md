# Linking Another Device

Add a second device that decrypts and syncs the same vault.

Linking needs a [sync plan](/user-guide/sync/how-sync-works). Without one, **Link new device**
explains the plan instead of showing a code, because a linked device would open an empty vault
of its own. On a free account, sign in on the new device with your recovery phrase instead.

<!-- screenshot: device linking screen with QR code and short code -->

## How Linking Works

When you link a new device:

1. The existing device creates a one-time key pair and puts its public key in the QR code and
   linking code
2. The new device reads the code, creates its own one-time key pair, and both devices derive the
   same shared secret from the two keys. Each device shows a 6-digit **verification code**
   computed from that secret
3. You approve the link on the existing device after checking that the two codes match
4. The existing device encrypts the vault key with a key derived from the shared secret and sends
   the encrypted vault key, its nonce and a key confirmation code through the server
5. The new device checks the confirmation code, decrypts the vault key, then pulls every encrypted
   item and decrypts it locally

The new device never receives your recovery phrase. The server only relays the encrypted vault
key and cannot read it.

## On the Existing Device

1. Open [Settings → Account](/user-guide/settings#account) → **Devices**
2. Choose **Link new device**
3. memrynote shows a **QR code** and a **linking code** — a long text string carrying the pairing data, meant to be copied, not typed by hand
4. Keep this screen open

Only the newest code is live. Choosing **Link new device** again cancels any code you generated
before it, so a device still holding an older QR code or linking string is told the session was
cancelled and has to scan the new one.

## On the New Device

1. Sign in to the same email
2. memrynote asks how to set up: **Link to an existing vault** vs **Create a new vault**
3. Choose **Link**
4. Either:
   - **Scan the QR code** with your camera (if available)
   - **Paste the linking code** (copied from the existing device)

### If the Sign-In Times Out

The sign-in on the new device is only valid for a few minutes. If linking takes longer than that,
memrynote tells you the sign-in timed out and asks you to sign in again and scan the code once
more. Nothing is lost — generate a fresh code on the existing device and repeat the steps above.

### If the Network Changes Mid-Link

Switching networks between scanning the code and finishing the link — Wi-Fi to cellular, or a
network that hands out a new address on its own — does not interrupt linking. The link is proven
by the scanned code itself, not by the network you scanned from. Older sync servers rejected the
final step after a network change and required a fresh code.

## Approval

The existing device shows an approval prompt:

- New device's name (auto-generated, editable)
- Verification code (6 digits)
- Platform (macOS / Windows / Linux)

Compare the verification code with the one the new device shows. If they match, approve. The
existing device sends the encrypted vault key and the new device starts pulling.

If something looks wrong, **deny** and start over.

## Choosing What to Pull

If the account holds **two or more vaults**, the new device asks which ones to pull before it
finishes linking. On desktop, you also choose a folder for a single cloud vault if the open
folder already contains local data. Linking does not merge those files into the cloud vault.

1. Pick a **parent folder** — each vault is created as its own folder inside it
2. Check the vaults you want on this device
3. Choose **Pull selected**

The first checked vault is the **primary**: memrynote creates its folder, opens it, and starts
syncing right away. The rest stay cloud-only and show up under **In your account** in the vault
switcher, where you can download them on demand.

If the pull fails — an unwritable folder, for example — the reason appears under the list and the
choice stays available, so you can pick a different folder and try again without redoing the link.

If the open folder is empty and the account has only one vault, linking skips this step.

## Signing In Without Linking

You can also set up a second machine with just your email code and **recovery phrase**, without a
linking code from the first device. The folder open on that machine then joins the vault your
account already syncs — memrynote binds it to the account vault instead of registering the folder
as a new one, so notes from both sides merge into one vault and sync starts immediately.

This matters on plans with a **one vault limit**: a second vault would be refused by the server,
and sync would keep failing until the vault was switched by hand.

If your account holds several vaults, this path picks the largest one. Use the vault switcher
(**In your account**) to download or open a different vault afterwards, and see
[Settings → Vault](/user-guide/settings#vault) to check which vault the open folder belongs to.

Creating an additional vault stays a deliberate action from the vault switcher — signing in never
creates one.

## Signing In Again on the Same Device

A device that was already linked signs in again with **just the email code** (or Google), with no
recovery phrase and no linking code. memrynote checks that the device still holds its keys, that
the vault key on it still matches your account, and that your account still lists the device. The
device keeps its place in the device list and picks up sync where it left off.

If any of that does not hold, for example after you revoked the device from another machine or
after the app's data was wiped, memrynote asks for the recovery phrase or a linking code as before.

Losing the network does not sign you out. After sleep, on a flight or while DNS is still waking up,
memrynote keeps you signed in and retries once the sync server can be reached. A keychain read that fails for a moment, or a refusal the server may still take back, is retried the same way and never asks you to sign in. That includes opening the app while the keychain is still locked: the sync icon keeps showing your last sync instead of "Sync disabled" until the keychain answers. You are signed out
only when the server rejects the device's session for good.

## Initial Sync Progress

After approval, the new device shows a sync progress screen:

- Notes downloading
- Tasks downloading
- Inbox items downloading
- Attachments downloading

For large vaults this can take minutes. The new device is usable as soon as the metadata pull finishes — attachments stream in the background.

## Listing Devices

Settings → Account → Devices shows every linked device:

- Name (rename inline)
- Last seen
- Platform
- Public key fingerprint

When signed in, memrynote refreshes this list from the sync server so newly linked or revoked
devices appear without waiting for another sync item to pull their keys. If the server is
unreachable, the local cached device list remains available.

The iPhone app tells an iPad from an iPhone and draws each with its own icon. That works for
an iPad or iPhone that signed in with a version that reports the device type. One that signed
in earlier keeps the phone icon, and so does every iPad in the desktop app's list.

## Revoking a Device

From the device list, click **Revoke**. Effects:

- The device's sealed vault key is removed from the server
- Future pulls from that device fail with auth errors
- The local data on that device is untouched (it's still readable until you wipe it)

Revoke when you no longer use a device. **Revoke immediately** if you suspect compromise — see [If You Think Your Key Leaked](/user-guide/sync/recovery-rotation#if-you-think-your-key-leaked).

Revoking is not permanent for that machine: signing in again from it registers the same device anew and restores its access. Revoking does not change your vault key, which cannot be replaced, so also keep your email account secure: signing in needs it.

## Lost Device

You **cannot** revoke from a device you don't have. Use any other linked device:

- In the Devices list, click **Revoke** on the lost device.

To revoke every device at once, use **Log out everywhere** on [memrynote.com](/user-guide/sync/web-account#profile).

If you have **only** the lost device, restore on a new machine using your **recovery phrase** (see [Recovery Key](/user-guide/sync/recovery-rotation)), then revoke the lost device from there.

## Renaming Devices

Click a device's name in the list to rename. The name is local convenience — it doesn't affect security or sync.

## Limits

An account can have up to 50 active devices. Setting up a 51st is refused until you revoke one: on a device that is signed in, open the Devices list and click **Revoke** on one you no longer use, then start setting up the new device again.

Practically: keep your active devices and revoke the rest.

## See Also

- [How Sync Works](/user-guide/sync/how-sync-works)
- [Recovery Key](/user-guide/sync/recovery-rotation)
