# Back up and restore a private server

Use the matching Compose kit and image. These commands require a configured owner,
standalone SQLite schema 39, and local storage with durable writes and SQLite locks.
They do not upgrade storage. Never copy a running volume or start an old volume as a restore.

**A restore loses server changes after the backup.** Keep recent backups and all local
copies. Without another copy, later edits and files are gone. A backup cannot unlock
content without a surviving client key or the recovery phrase. Keep the phrase offline,
separate from the server and backups. Never type it on the host.

## Take a cold backup

1. In the kit directory, prepare a private directory on encrypted storage. The image runs
   as UID 1000. For rootless Docker, use the corresponding mapped host UID. Only the
   container user should have access. Allow space for a full copy. Use a new snapshot
   name each time. Do not put backups inside the data volume.

   ```sh
   sudo install -d -m 0700 -o 1000 -g 1000 "$PWD/backups"
   ```

2. Stop the server. Disable automatic restarts and keep other operators off the volume.
   The backup command refuses another writer on the same volume. It prints the
   inventory SHA-256 only after checking the snapshot. Stop on any error.

   ```sh
   docker compose stop sync
   docker compose run --rm -T -v "$PWD/backups:/backup" sync backup /backup/first
   ```

3. Record the printed digest, date, origin, and image version separately in trusted
   storage. The digest is not a password or signature. If someone can replace both
   the digest and the snapshot, verification cannot establish their source.
   Enter the recorded digest and verify the backup:

   ```sh
   read -r digest
   docker compose run --rm -T -v "$PWD/backups:/backup:ro" sync verify /backup/first "$digest"
   ```

4. Expect `Backup verified.` For a routine backup, resume with `docker compose up -d --wait`.
   For a move, keep the source stopped. Securely copy the complete directory off the host.
   Preserve hidden files, ownership, and private permissions. Keep the kit, proxy settings,
   and TLS credentials separately. Do not publish the backup or put it in source control.

The v1 directory is **not encrypted as a whole**. It contains SQLite metadata, encrypted
objects, the object index key, and the instance identity and server signing key.
`backup-v1.json` lists file names and digests. Verification checks the inventory, keys,
owner, database, object checksums, and known record, snapshot, and chunk references.
It detects any missing captured manifest. The server cannot infer a manifest already
missing before capture from an encrypted note. Check files on a recovered client too.

## Restore on an empty host

1. Load the matching image. Set the same HTTPS origin in the new kit. Use a new, empty
   Compose data volume. **Do not run `up` yet.** First startup creates a different instance.
   Put the backup under `backups/first` and enter the separately recorded digest.

   ```sh
   read -r digest
   docker compose run --rm -T -v "$PWD/backups:/backup:ro" sync restore /backup/first "$digest"
   ```

2. Expect `Restore verified.` The server cannot start yet. Stop and isolate the original
   host and every other copy. Disable their restart policies and remove their routes to
   devices. If you cannot prevent them from serving again, **do not activate**. SQLite
   protects only a single volume. No command can fence independent copies across hosts.
3. Confirm that you fenced the other writers. Activation rechecks the staged copy,
   retires previous grants and unfinished uploads, and publishes a new random generation.
   It retains the original owner, instance ID, and origin.

   ```sh
   docker compose run --rm -T sync activate "$digest" --old-writer-fenced
   docker compose up -d --wait
   docker compose ps
   ```

4. Restore the trusted HTTPS proxy. Run `docker compose exec sync memry-sync login`
   separately for each device you still trust. Check the instance ID. Unlock in the app
   with a retained key, recovery phrase, or approval from a freshly authorized device.
   Never authorize a lost device, even if it was in the backup. Let each device reconcile
   before it sends queued edits. Check a note, a journal entry, and the attachment bytes.

If a command fails, stop. Check the origin, version, permissions, free space, and digest.
After an interrupted backup, use a new name. After a failed restore or uncertain
activation, fence that target too. Retry with a verified backup on another empty volume.
Do not rename files to force startup. If a client reports missing history, preserve its
local folder and pending work. Find a newer complete backup. Do not rebind or erase the folder.
