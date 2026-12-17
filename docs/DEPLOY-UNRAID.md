# Deploying Coach Potato on Unraid

Coach Potato ships as one Docker image, `ghcr.io/yanko/coachpotato`, for `linux/amd64` and `linux/arm64`. The amd64 image runs on older CPUs without AVX2 (Sandy Bridge and later); every release has to pass that check before it's published. The image is public, so Unraid needs no registry login.

Tags:
- `:0.1.0` (a version, recommended): updates happen when you choose to change the tag.
- `:latest`: follows every release; Unraid's "check for updates" offers it automatically.

---

## 1. First install

### 1.1 Shares (once)
1. **Shares → Add Share**, name it `coachpotato-inbox`. This is the watched folder: Efergy CSVs and Green Button XML files copied here are imported automatically (then moved to `processed/` or `failed/`). To drop files from a Mac or PC, or have the browser save downloads straight into it, see [1.5](#15-map-the-inbox-share-on-a-mac-or-pc).
2. Recommended: a share for the **second backup copy** on a different device from `appdata` (see [section 5](#5-why-a-second-backup-copy-on-another-share)), e.g. `backups`.

`appdata` already exists on a standard Unraid install.

### 1.2 Add the template (once)
Either:
- **Flash share:** download [`unraid/coachpotato.xml`](https://raw.githubusercontent.com/yanko/coachpotato/main/unraid/coachpotato.xml) and save it as `config/plugins/dockerMan/templates-user/my-coachpotato.xml` on the `flash` share; or
- **Terminal** (Unraid's `>_` button):
  ```bash
  wget -O /boot/config/plugins/dockerMan/templates-user/my-coachpotato.xml https://raw.githubusercontent.com/yanko/coachpotato/main/unraid/coachpotato.xml
  ```

### 1.3 Create the container
1. **Docker** tab → **Add Container**.
2. **Template** → under *User templates* pick **coachpotato**.
3. Check the fields:

   | Field | Default | Notes |
   |---|---|---|
   | Repository | `ghcr.io/yanko/coachpotato:latest` | Replace `latest` with a version (e.g. `0.1.0`) to update only when you choose |
   | WebUI port | `8080` | Change the **host** port if another container uses 8080 |
   | Config | `/mnt/user/appdata/coachpotato` | Database, archived raw files, backups |
   | Inbox | `/mnt/user/coachpotato-inbox` | The share from 1.1 |
   | Backup copy (another share) | empty | e.g. `/mnt/user/backups/coachpotato`; every backup is copied here as well |
   | PUID / PGID | `99` / `100` | *Show more settings*. Unraid's `nobody:users`; the app never runs as root |
   | UMASK, TZ, TRUST_PROXY, UPLOAD_MAX_MB, LOG_LEVEL | | *Show more settings*; the defaults are fine |

4. **Apply**. Unraid pulls the image (about 100 MB) and starts the container.
5. After a minute the Docker tab shows the container as **healthy** (the image checks `/api/health` itself).

### 1.4 First run
1. Click the container icon → **WebUI** (or open `http://<server>:8080`).
2. The setup page asks for an **admin** username and password. There's no default account.
3. Import data: **Imports** → drop `HH.CSV`, `DD.CSV`, `MM.CSV` from the E-Max USB stick (and the Hydro One Green Button XML if you have it), or copy them into the inbox share.
4. **Settings → Backups**: check that nightly backups are on and that **Second copy** shows `/backup-copy` (if it says "Not set", the folder isn't mapped). **Last nightly** shows the time and result of the latest nightly backup, including the error if it failed.

### 1.5 Map the inbox share on a Mac or PC
Once the share is mapped, you can save Hydro One's Green Button file straight into it. The dashboard reminds you when the meter data is more than 35 days old; one download covers up to 24 months, and files that overlap what's already imported merge without duplicates.

In the examples, `tower` is the server's name (Unraid's default) and `192.0.2.10` stands for its address; use your own.

**On Unraid (once)**
1. **Users → Add User**: a user for file access, e.g. `coachpotato`, with a password. Windows 11 refuses guest access to shares, so use a user rather than a public share.
2. **Shares → `coachpotato-inbox` → SMB Security Settings**: *Export* **Yes**, *Security* **Private**, and give that user **Read/Write**. Apply.

**Mac**
1. Finder → **Go → Connect to Server** (⌘K), enter `smb://tower/coachpotato-inbox` (or `smb://192.0.2.10/coachpotato-inbox`) → **Connect**.
2. Sign in as the user from step 1 and tick **Remember this password in my keychain**. The share appears in Finder under *Locations* and at `/Volumes/coachpotato-inbox`.
3. To mount it at every login: **System Settings → General → Login Items & Extensions → Open at Login → +**, then pick the share.

**Windows**
1. File Explorer → **This PC** → **⋯ → Map network drive**.
2. Pick a drive letter (e.g. `I:`), folder `\\tower\coachpotato-inbox` (or `\\192.0.2.10\coachpotato-inbox`).
3. Tick **Reconnect at sign-in** and **Connect using different credentials** → **Finish**, then sign in as the user from step 1 and tick **Remember my credentials**.

**Save downloads straight into the inbox**

Either make the share the download folder, or have the browser ask each time and pick the share for the Hydro One file (recommended, so other downloads don't land in the inbox):

| Browser | Setting |
|---|---|
| Safari | **Settings → General → File download location**: *Ask for each download*, or *Other…* → the share |
| Chrome | **Settings → Downloads**: turn on *Ask where to save each file before downloading*, or **Location → Change** → the share |
| Edge | **Settings → Downloads**: turn on *Ask me what to do with each download*, or **Location → Change** → the share |
| Firefox | **Settings → General → Files and Applications**: *Always ask you where to save files*, or *Save files to* → the share |

Notes:
- Files still downloading (`.crdownload`, `.part`, `.download`, `.tmp`) are left alone. The inbox imports a file once it has stopped changing, then moves it to `processed/` (or `failed/`, with a `.log` that says why). The result also shows on **Imports**.
- The inbox takes `.csv`, `.xlsx` and `.xml`. If a download arrives as a `.zip`, unzip it into the share. A customer-information file (name, address, account) is refused, not stored, and moved to `failed/`.
- Nothing in the share is deleted: clear out `processed/` whenever you like (the app keeps its own copy of every imported file in `/config`).

---

## 2. Updating

**With `:latest`:** Docker tab → **Check for updates** → **apply update** on `coachpotato`.

**With a version tag:** click the icon → **Edit** → change the tag in *Repository* (e.g. `0.1.0` → `0.2.0`) → **Apply**.

On start, the new version checks the database. If the update brings database migrations, it first writes a backup, `/config/backups/coachpotato-…-pre_migrate.zip` (also copied to the backup share), then migrates. The container log (icon → **Logs**) shows one line naming the migrations and the backup. Migrations run in one transaction: if one fails, nothing changes, the container stops, and the log says which migration failed and which backup to restore if you want to go back.

---

## 3. Rollback

1. Icon → **Edit** → set *Repository* back to the previous version (e.g. `ghcr.io/yanko/coachpotato:0.1.0`) → **Apply**.
2. If the newer version had migrated the database, restore the backup it took **before** migrating, so the data matches the older version:
   - **In the app:** Settings → Backups → find the backup labelled **Before an upgrade** (`…-pre_migrate.zip`) from that update → **Restore**. A safety backup of the current state is taken first.
   - **Or from the terminal:**
     ```bash
     docker exec coachpotato coachpotato restore /config/backups/<name>-pre_migrate.zip
     ```
3. Anything imported after the update isn't in that backup. Copy those files into the inbox again (they're in the inbox's `processed/` folder) or upload them.

If the update failed during migration, step 1 is enough: the database was left unchanged.

---

## 4. Offline install (no access to GHCR)

On a Mac or PC with Docker:
```bash
docker pull --platform linux/amd64 ghcr.io/yanko/coachpotato:0.1.0
```
```bash
docker save --platform linux/amd64 -o coachpotato-0.1.0-amd64.tar ghcr.io/yanko/coachpotato:0.1.0
```
(`--platform linux/amd64` matters on Apple silicon and other arm64 machines: Unraid needs the amd64 variant.)

Copy the `.tar` to any share on the server, then in Unraid's terminal:
```bash
docker load -i /mnt/user/<share>/coachpotato-0.1.0-amd64.tar
```

Create or edit the container as in section 1.3 with *Repository* set to exactly `ghcr.io/yanko/coachpotato:0.1.0`. Unraid tries to pull the image on **Apply**; without access to GHCR that pull fails and the error is shown, and the container is then created from the image you loaded. Check on the Docker tab that it starts and turns healthy; if it wasn't created, `docker image ls ghcr.io/yanko/coachpotato` should list the loaded image and its tag must match *Repository* exactly.

---

## 5. Why a second backup copy on another share

Logs (v0.3.0): the container log still shows every server line. The app also keeps its own logs, server and browser, in `/config/logs` (one file per day, at most 14 days or 50 MB by default; Settings → Backups & maintenance → Log retention), shown on **Activity → Logs** for admins. They hold no passwords or tokens. Backups don't include them.

Backups are written to `/config/backups`, which lives in `appdata`, on the same device as the database. That protects against mistakes (a bad import, an update you want to undo) but not against losing that device: if the pool or disk holding `appdata` fails or is corrupted, the database **and** its backups go together. And if the array has no parity, or `appdata` sits on a single-device pool, nothing else protects it.

Map **Backup copy** to a share whose files live on a different device: the array when `appdata` is on a cache pool, another pool, or a NAS mounted with Unassigned Devices. Every backup (nightly, manual, before an update, before a restore) is then also written there. The app checks that the folder is writable on start and warns in the log if it isn't; a backup fails visibly rather than silently skipping the copy.

---

## 6. Users

Settings stay with the first admin until you add people. **Users** (in the menu, admins only) → enter a username and a role → **Create invite link** → copy the link and send it yourself (Coach Potato sends no email). The link works once and expires after 7 days. The person opens it, chooses a password and is signed in.

- **Viewer**: dashboards, reports and exports. **Editor**: also imports, overrides, sensor and tariff settings, rebuild. **Admin**: also users, backups, restore, factory reset and the audit log.
- **Forgot password:** Users → **Reset link** next to the person (valid 24 h). Using it signs them out everywhere else. If no admin can sign in: `docker exec coachpotato coachpotato reset-admin-password`.
- **Disable** ends the person's sessions at once; they're never deleted, and **Enable** brings them back. The last active admin can't be disabled or demoted.

Links contain the address you opened Coach Potato at (e.g. `http://192.0.2.10:8080/invite#…`). Use the address the other person will reach it at.

---

## 7. Command line

From Unraid's terminal (or the container's console):
```bash
docker exec coachpotato coachpotato backup
```
Other commands: `restore <zip>`, `rebuild`, `reset-admin-password [user]`, `factory-reset --confirm <instance name>`. They run as the app's user, not root, so file ownership in `appdata` stays right.

---

## 8. Other ways to run it

- **Compose Manager plugin** (or any Docker host): `compose.prod.yaml` in the repository runs the same image; set `COACHPOTATO_CONFIG` and `COACHPOTATO_INBOX` to real paths and uncomment the backup-copy line.
- **A private image** (if you build your own): create a GitHub token with `read:packages` and run `docker login ghcr.io` in Unraid's terminal. Unraid keeps `/root` in RAM, so the login is lost on reboot; a public image avoids that.

---

## 9. Troubleshooting

| Symptom | Fix |
|---|---|
| Container won't start, log says the port is in use | Edit → change the **host** side of *WebUI port* |
| Log warns the inbox (or backup copy) isn't writable, or Imports says the inbox is paused | The share must be writable by `PUID:PGID` (99:100 by default). Fix permissions with **Tools → New Permissions** on that share, or set PUID/PGID to the share's owner. The inbox resumes by itself once it is writable; the rest of the app keeps running |
| `refusing to run as root (PUID=0)` | Set PUID to a normal user id (99 is Unraid's default) |
| Container stops after an update, log names a failed migration | Roll back (section 3, step 1) and report the log line |
| Lost the admin password | `docker exec coachpotato coachpotato reset-admin-password` prints a new one |
| Black page at `http://<server-ip>:<port>` (v0.1.0 only) | v0.1.0 told browsers to load its assets over https. Update to v0.1.1 or later |

Coach Potato serves plain HTTP and sends no HSTS header. If you put a TLS reverse proxy in front, let the proxy add HSTS.
