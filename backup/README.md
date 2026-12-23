# Nexus backups and recovery

**Do this now.** Save `Nexus-Recovery-Key.txt` and `cloud.json` from **Documents → Nexus Recovery** in your password manager or another secure place outside this computer. The whole recovery folder can also be copied to an encrypted USB drive kept separately. Anyone who has both the key and an archive can read the entire database. Keep the key out of chat, Git, screenshots and the Cloudflare namespace.

The recovery key is essential. The Windows copy used by scheduled backups is tied to this Windows account. You cannot recover a lost key from the encrypted archives.

## What is protected

- Nexus project records, active and archived tasks, run evidence, project settings, memory, team presets, Nexus conversations and event history, plus the optional Git sync pairing file.
- Project source files and changes in worktrees live outside this database. Push committed work to its own Git remote and separately protect unfinished local files. Browser preferences, account sessions, local credentials, other apps' chats and Windows registration are outside this backup.
- To see the last success on each destination, open **Documents → Nexus Recovery → Last backup.txt**. Check any warning or timestamps older than an hour while the PC is awake and signed in.

## Settings → Backups

The tab covers **all projects** in the paired Nexus database. Search restore points by date or time and filter by location. Each row represents one snapshot, even when both destinations have a copy. Owner-only **Remote** shows dates, sizes, locations and alerts while the engine is online. Use **This PC** or the local dashboard for these actions.

1. Select **Back up now** to save an encrypted snapshot and verify both destinations. Check the per-location timestamps if one fails.
2. Select **Restore** to verify a copy and preview its contents. This step leaves the live database unchanged. Choose **Cancel** to stop here.
3. Before proceeding, let runs, checks and queued work finish across every project. Type **RESTORE** within five minutes and select **Restore workspace**. Nexus requires a verified safety copy on both destinations before replacing the workspace and restarting. If it cannot make that copy, the restore stops.
4. Review your projects after the restart. Reconnect assistants and check publishing settings before resuming work. Old queues, agent permissions and approvals are cleared. Project files and Git history stay in place. If project paths or Git sync pairings have changed, use the separate recovery procedure below.

Windows sends an alert when a scheduled run fails, even with the dashboard closed. Windows notification settings can silence this alert. Nexus also displays a warning until a scheduled backup succeeds and flags a missed check after 65 minutes. Manual backups do not clear a scheduled failure. For optional browser notifications while Nexus is open, turn on **Browser alerts**. If the browser blocks permission inside Studio, open the local dashboard directly.

## Get a recovery copy on a replacement PC

Use a private working folder on a trusted PC. Install Node.js 26 for Windows. Put `nexus-backup.mjs`, `Nexus-Recovery-Key.txt` and `cloud.json` there. The script is also in the private AgentDashboard repository under `backup/`. The examples below use PowerShell in this recovery folder. Keep the folder out of Git and cloud sync.

### From Cloudflare

1. Sign in to the Cloudflare account that contains the private Workers KV namespace **nexus-backups-v1**. The backup has no public URL.
2. Install the same CLI locally in a separate tools folder, then log in with KV access. If the CLI is already installed and authenticated, set `$cli` to that installation's `node_modules\cf\bin\cf` and skip the install and login.
3. List recovery points. The newest appears first. Restore to a **new folder**. The tool refuses to overwrite an existing folder.

```powershell
npm.cmd install --prefix .\tools --ignore-scripts --no-audit --no-fund cf@1.1.0
$cli = '.\tools\node_modules\cf\bin\cf'
node $cli auth login
node .\nexus-backup.mjs list .\cloud.json $cli
node .\nexus-backup.mjs recover-cloud .\cloud.json $cli .\Nexus-Recovery-Key.txt .\Restored
```

Append an exact `.nxb` name from the list to the last command to restore an earlier point. If a just-written object is missing, wait a minute and refresh. [Cloudflare KV reads can take time to reflect a write](https://developers.cloudflare.com/kv/concepts/how-kv-works/). A missing or corrupt part, incorrect key or failed SQLite check stops recovery.

If you have only the key, find the account ID and the namespace ID for **nexus-backups-v1** in the Cloudflare dashboard. Set the two values below to reconstruct the missing `cloud.json`. This command reads the key locally. It does not print it.

```powershell
$account = 'YOUR_ACCOUNT_ID'
$namespace = 'YOUR_NAMESPACE_ID'
node -e 'const fs=require("node:fs"),crypto=require("node:crypto");const keyId=crypto.createHash("sha256").update(Buffer.from(fs.readFileSync("Nexus-Recovery-Key.txt","utf8").trim(),"base64")).digest("hex");fs.writeFileSync("cloud.json",JSON.stringify({account:process.argv[1],namespace:process.argv[2],keyId}),{flag:"wx"})' $account $namespace
```

### From the second disk

If the original storage disk survived, choose a file from `D:\Nexus Backups`. No Cloudflare login is required.

```powershell
$file = Get-ChildItem -LiteralPath 'D:\Nexus Backups' -Filter 'nx1-*.nxb' |
    Sort-Object Name -Descending | Select-Object -First 1
node .\nexus-backup.mjs restore $file.FullName .\Nexus-Recovery-Key.txt .\Restored
```

## Bring the workspace back

1. Successful recovery prints the snapshot date, counts and checksums. Compare them to the intended date and project count. The restored folder contains a readable database. Protect it like the live workspace.
2. Keep the server and supervisor stopped. On a replacement PC prepare a clean checkout of AgentDashboard and clone the project repositories to their expected locations. Avoid starting Nexus until the copy is in place. On an existing PC, preserve the current database and all matching `-wal` and `-shm` files together in a separate location after shutdown. Never put a recovered database beside an old journal.
3. Copy the restored `.state-orbit.sqlite` into the inactive installation. On this setup the folder is `C:\AIProjects\AgentDashboard`. Keep `.state-sync.json` aside until you have checked both paths, branches and working trees. Startup can reconcile paired repositories immediately.
4. Review the saved project paths, queues, connector grants, pending approvals and publishing settings before reconnecting the relay or starting workers. An earlier snapshot may contain approvals since used or revoked. Sign in to providers again and pair the replacement PC following the [main guide](../README.md). Check **Review → Attention** and **Timeline → History**. Resume unfinished work only after checking which local files survived.
5. Keep the original encrypted recovery points. On a replacement PC, set up a new backup job in a new empty namespace and save its matching new key separately. Verify a cloud restore before retiring the old setup. Remove temporary plaintext copies when no longer needed.

## How the automatic job works

- Windows Task Scheduler runs **Nexus database backup** at sign-in and every 30 minutes for the signed-in user, including while locked. The PC must be awake. Windows is configured to run missed starts when possible and request two retries at five-minute intervals. The backup tool also retries uploads itself, even if Windows waits until the next regular run. Changes after the last successful snapshot remain at risk.
- The backup runs from `%LOCALAPPDATA%\NexusBackup` independently of the Nexus service and working tree. Its configuration, status, Windows-protected key and pinned Cloudflare CLI live there. The task runs with limited privileges. It does not open a browser.
- The tool uses [SQLite online backup](https://nodejs.org/api/sqlite.html#sqlitebackupsourcedb-path-options) through a read-only connection, checks the copy, compresses it, encrypts it with [AES-256-GCM](https://nodejs.org/api/crypto.html) and tests decryption before writing. It verifies the local file and reads back the cloud data. A failure at either destination still lets the other succeed.
- Each destination keeps the newest points across up to 24 half-hour intervals, 30 days and 8 weeks. These overlap. A 480 MiB target per destination can shorten history as the database grows. The three newest copies are always retained. Rotation happens only after a verified successor. Stored recovery points do not expire just because the PC has gone offline.
- The scheduled tool splits large encrypted files into parts below the [KV value limit](https://developers.cloudflare.com/kv/platform/limits/). Monitor account usage if project history grows. The local database snapshot must fit in memory. The restore tool limits decompression to 1 GiB.
- The free Cloudflare plan allows 1,000 Workers KV list operations per day for the whole account. Each scheduled backup needs one for its cleanup. The dashboard asks for the list once after each finished backup run while a **Remote** dashboard is open, and while the **Backups** screen on this PC is open (when it opens, on **Refresh** and after each finished run). When the limit is reached, backups are still written to both destinations, while the cleanup of old cloud copies and the cloud column of the **Backups** screen wait until midnight UTC.
- If Cloudflare stops responding, the tool retries the same encrypted upload after 3, 12 and 30 seconds. These retries share a budget across all parts. Clear access or configuration errors stop the upload immediately. A separate read-back check allows time for a new key to appear. The tool limits cloud work to eight minutes so the scheduled job has time to finish.
- A missed upload with a verified local copy goes on a retry list. After verifying the newest backup, a later run can repair one older point from disk if time permits. The tool checks the file and decrypts it before sending the original encrypted bytes. The retry list follows local retention. A damaged point goes to the end of the list.
- **Last backup.txt** reports the number of copies waiting and the most recent cloud issue, including its time, stage, category and attempt. A later successful run can still show that historical issue. These records exclude raw command output and credentials. Check the current destination timestamps first.
- If cloud updates stop, check the internet connection and sign-in of the backup CLI. The task uses the user's separate Cloudflare CLI session. Use `node "$env:LOCALAPPDATA\NexusBackup\node_modules\cf\bin\cf" auth login` if it needs renewal. Check the latest report after starting a manual backup.

```powershell
Start-ScheduledTask -TaskName 'Nexus database backup'
Get-ScheduledTaskInfo -TaskName 'Nexus database backup'
Get-Content "$env:LOCALAPPDATA\NexusBackup\status.json"
```

## Fresh installation only

The existing PC is already configured. These commands create a **new** key and installation. Use a dedicated empty KV namespace in the intended account with no Worker binding. Have Node 26, the Cloudflare CLI login, a working Nexus checkout, a populated database and the pinned npm packages available offline. The installer refuses to overwrite existing folders. Run as the owner in PowerShell from the dashboard root.

```powershell
node --test backup/backup.test.mjs
.\backup\install.ps1 -AccountId $account -NamespaceId $namespace
node "$env:LOCALAPPDATA\NexusBackup\nexus-backup.mjs" run
.\backup\schedule.ps1
```

Store the portable recovery files off the PC and verify a restore to a fresh folder. Updating the repository does not replace the scheduled copy. To update the job, wait until it is idle, update only the tested tool files, preserve the key and configuration, and verify another restore.
