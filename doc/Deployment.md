# AWS EC2 Deployment

This guide walks through deploying Dave's Gaze (and two sibling Node.js apps — Argonauts and Scenescape) to a single Amazon Linux 2023 EC2 instance, fronted by nginx with Let's Encrypt TLS.

Follow Phases 0 through 9 to get Dave's Gaze live. Phase 10 covers adding Argonauts and Scenescape once you're ready to migrate them from their current home.

---

## Target topology

- One **t4g.medium** instance (arm64, 2 vCPU, 4 GB RAM, ~$24/mo on-demand)
- **Amazon Linux 2023** arm64 AMI
- **30 GB gp3** root volume (comfortable headroom for three apps plus data and logs)
- **Elastic IP** allocated and associated, so DNS targets survive stop/start
- **Security group** with inbound 22, 80, 443 only; everything app-level bound to `127.0.0.1`
- **nginx** as reverse proxy — one `*.conf` file per app under `/etc/nginx/conf.d/`
- **pm2** managing all Node processes, restarted on reboot via systemd
- **Let's Encrypt** TLS certs via `certbot --nginx`, auto-renewing

Domain → local port mapping:

| Domain(s)                                                     | Port | App         |
|---------------------------------------------------------------|------|-------------|
| `davesgaze.com`                                               | 3000 | Dave's Gaze |
| `argonautsunited.com`                                         | 4200 | Argonauts   |
| `pax-gallery.com`, `scenescape.com`, `thecrossroads.gallery`  | 8100 | Scenescape  |

---

## Phase 0 — Install & configure the AWS CLI on your Mac

Skip to Phase 1 if you'd rather drive everything from the AWS Console. The CLI is useful for allocating the Elastic IP, looking up the right AMI, and scripting repeat work later.

```bash
# Install (Homebrew)
brew install awscli

# Verify
aws --version       # should print aws-cli/2.x

# Configure default profile with an IAM user that has EC2 + Route 53 permissions
aws configure
# AWS Access Key ID:     <from IAM console>
# AWS Secret Access Key: <from IAM console>
# Default region:        us-west-2          # or your preferred region
# Default output:        json
```

If you don't already have an IAM user for this, create one in the AWS Console under **IAM → Users** with the `AmazonEC2FullAccess` policy attached. (You can tighten this later.) Generate an access key under the user's **Security credentials** tab.

---

## Phase 1 — Launch the EC2 instance

Use the Console (easier for a one-shot initial launch) or CLI. Console steps:

1. **EC2 → Launch instance**
2. **Name:** `gallery-server` (or your preference)
3. **AMI:** Amazon Linux 2023, **64-bit (Arm)**
4. **Instance type:** `t4g.medium`
5. **Key pair:** Create a new key pair (RSA, `.pem` format), name it `gallery-server-key`, and download it. Move it to `~/.ssh/` and `chmod 400 ~/.ssh/gallery-server-key.pem`.
6. **Network settings → Edit:**
   - VPC: default is fine
   - Auto-assign public IP: Enable (temporary; we'll replace with an Elastic IP next)
   - **Firewall (security group) → Create security group:**
     - Name: `gallery-server-sg`
     - Description: Web server — SSH, HTTP, HTTPS
     - Rules:
       - SSH (22) from **My IP** (tighten later; see Phase 9)
       - HTTP (80) from 0.0.0.0/0
       - HTTPS (443) from 0.0.0.0/0
       - *(Optional, only if you plan to use mosh)* Custom UDP, port range **60000–61000**, from **My IP**
7. **Configure storage:** 30 GB, gp3
8. **Launch instance**

Allocate and associate an Elastic IP so DNS stays stable across stop/start:

```bash
# Allocate
aws ec2 allocate-address --domain vpc
# Note the AllocationId in the response (eipalloc-xxxx)

# Find your instance ID
aws ec2 describe-instances --filters "Name=tag:Name,Values=gallery-server" \
    --query 'Reservations[].Instances[].InstanceId' --output text

# Associate
aws ec2 associate-address \
    --instance-id i-xxxxxxxx \
    --allocation-id eipalloc-xxxx
```

Or do both via the Console: **EC2 → Elastic IPs → Allocate Elastic IP address → Associate**. Note the IP — you'll put it in DNS next.

---

## Phase 2 — First login and base packages

```bash
ssh -i ~/.ssh/gallery-server-key.pem ec2-user@<elastic-ip>
```

Then on the instance:

```bash
# Update the system
sudo dnf update -y

# System packages (nginx, certbot, git, plus build tools for any native npm modules
# that don't ship a prebuilt arm64 binary)
sudo dnf install -y git nginx certbot python3-certbot-nginx \
                    gcc-c++ make python3
```

### Node.js via nvm

NodeSource's RPM works, but it pins the whole machine to a single Node version. Because this box will eventually host multiple Node apps (Argonauts, Scenescape), nvm is the better choice — it's user-scoped and lets each app pick its own version via a `.nvmrc` file.

```bash
# Install nvm (user-scoped, no root needed)
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash

# The installer appends init lines to ~/.bashrc. Reload so nvm is on PATH now.
source ~/.bashrc

# Sanity check
command -v nvm        # should print: nvm

# Install Node versions. Dave's Gaze runs on Node 20 LTS.
nvm install 20
nvm alias default 20

# pm2 — installed into the current (default) nvm Node. If you switch default
# later, you'll need to reinstall pm2 into that version.
npm install -g pm2

# Verify
node --version        # v20.x
pm2 --version
nginx -v              # 1.26+
certbot --version
```

When Argonauts and Scenescape are migrated in Phase 10, drop a `.nvmrc` file in each app's directory containing the version string (e.g. `20.11.1` or `lts/iron`), and `nvm use` will pick it up automatically when you `cd` in.

Enable and start nginx:

```bash
sudo systemctl enable --now nginx
# Browse to http://<elastic-ip> — should show the nginx welcome page.
```

### Optional: emacs

Handy for editing config files on the instance. The `emacs-nox` variant skips the X11/GUI dependencies — pointless on a headless server anyway:

```bash
sudo dnf install -y emacs-nox

# Launch in terminal mode
emacs -nw /etc/nginx/nginx.conf
```

(Nothing later in the guide assumes emacs; `nano` and `vi` are already installed and work fine.)

### Optional: mosh

[mosh](https://mosh.org/) is a drop-in SSH replacement that survives network changes and long idle periods — useful if you're on flaky wifi or laptop-lid-closing a lot. It's not in the default AL2023 repos, and the EPEL-9 fallback is incompatible with AL2023's `redhat-release`, so it has to be built from source.

First make sure you added the UDP 60000–61000 rule to the security group back in Phase 1 — mosh needs it.

On the instance:

```bash
# Build dependencies
sudo dnf install -y gcc-c++ make protobuf-compiler protobuf-devel \
                    ncurses-devel openssl-devel zlib-devel \
                    perl perl-IO-Tty

# Fetch, build, install — use the GitHub Releases URL, not mosh.org
# (mosh.org's download URL returns an HTML redirect that breaks tar).
cd /tmp
curl -LO https://github.com/mobile-shell/mosh/releases/download/mosh-1.4.0/mosh-1.4.0.tar.gz
tar xzf mosh-1.4.0.tar.gz
cd mosh-1.4.0
./configure
make -j$(nproc)
sudo make install

# Verify
mosh --version
```

There's nothing to enable or start — `mosh-server` is spawned per-session by the `mosh` client over SSH, not run as a daemon. Once installed, connect from your Mac with:

```bash
mosh --ssh="ssh -i ~/.ssh/gallery-server-key.pem" ec2-user@<elastic-ip>
```

For persistence across mosh disconnects (e.g. instance reboot, or if you genuinely drop the mosh session), run your work inside `tmux`:

```bash
sudo dnf install -y tmux
tmux new -s main          # new session
# Ctrl-b d to detach; later: tmux attach -t main
```

---

## Phase 3 — DNS: point davesgaze.com at the Elastic IP

In whatever DNS host manages `davesgaze.com`, create:

- **A record** `davesgaze.com` → `<elastic-ip>`
- **A record** `www.davesgaze.com` → `<elastic-ip>` (if you want www to work too)

Verify propagation before moving on — certbot will fail if DNS hasn't caught up:

```bash
# From your Mac
dig +short davesgaze.com            # should print the Elastic IP
dig +short www.davesgaze.com        # same
```

---

## Phase 4 — Clone and build Dave's Gaze

Back on the EC2 instance:

```bash
cd ~
git clone <your-repo-url> daves-gaze
cd daves-gaze

# Config files (all gitignored — must be populated by hand)
cp .env.example .env
cp config/site.json-EXAMPLE config/site.json
cp config/google-api-config.json-EXAMPLE config/google-api-config.json
```

Edit the three config files with `nano` (or `vi`):

**`.env`** — at minimum:

```
PORT=3000
PHOTO_SOURCE=drive
GOOGLE_DRIVE_ROOT_FOLDER_ID=<the Drive folder ID>
GOOGLE_SERVICE_ACCOUNT_KEY_FILE=./config/google-api-config.json
ADMIN_USERNAME=<your admin username>
ADMIN_PASSWORD=<a long random password>
SESSION_SECRET=<another long random string>
LOG_LEVEL=INFO
```

`LOCAL_PHOTO_ROOT` is deliberately unset — Drive mode is DB-only, and leaving it empty means any accidental disk access in Drive mode will fail loudly rather than silently.

**`config/site.json`** — set `siteName`, `copyrightName`, etc. per the example file.

**`config/google-api-config.json`** — paste the service-account JSON key. File permissions matter:

```bash
chmod 600 config/google-api-config.json
chmod 600 .env
```

Install and build:

```bash
npm ci                 # or npm install
npm run build
```

Smoke-test without pm2 first, so any config errors show up immediately:

```bash
node dist/server.js
# Expect: "Server listening on port 3000" or similar
# Ctrl-C to stop
```

---

## Phase 5 — pm2

```bash
cd ~/daves-gaze

# --interpreter=$(which node) pins the full nvm Node path into pm2's dump file.
# Without it, pm2 just records "node" and whichever `node` is on PATH at reboot
# time runs the app — which breaks as soon as you add a second app on a
# different Node version.
pm2 start dist/server.js --name davesgaze --update-env --interpreter=$(which node)
pm2 save                                # persist the process list
```

Now wire pm2 into systemd so processes come back after a reboot. **Order matters when using nvm:** the systemd unit that `pm2 startup` generates bakes in whatever PATH your shell has at that moment. If nvm's Node shim isn't on PATH, the unit can't find `node` on reboot and nothing starts.

```bash
# Make sure the default nvm Node is active in this shell
nvm use default
which node            # should print ~/.nvm/versions/node/v20.x.x/bin/node

# Generate the startup script — pm2 prints a `sudo env PATH=... pm2 startup ...`
# command. Copy/paste it back in exactly as printed; that's what installs the
# systemd unit with the correct PATH baked in.
pm2 startup systemd -u ec2-user --hp /home/ec2-user
```

Verify:

```bash
pm2 list              # shows davesgaze | online
curl -s localhost:3000/ | head    # should print the home page HTML
pm2 logs davesgaze --lines 50      # tail the logs
```

Reboot test (optional but worth doing once, while it's still easy to debug):

```bash
sudo reboot
# reconnect (ssh or mosh), then:
pm2 list              # davesgaze should be "online" again with no intervention
```

If pm2 didn't come back, the usual culprit is PATH. Fix with:

```bash
pm2 unstartup systemd         # remove the broken unit
nvm use default
pm2 startup systemd -u ec2-user --hp /home/ec2-user
# re-run the sudo command pm2 prints
pm2 save
```

Log rotation (keeps pm2's logs from filling the disk):

```bash
pm2 install pm2-logrotate
pm2 set pm2-logrotate:max_size 10M
pm2 set pm2-logrotate:retain 7
```

---

## Phase 6 — nginx server block for davesgaze.com

Amazon Linux 2023 drops site configs directly into `/etc/nginx/conf.d/`. Create:

```bash
sudo nano /etc/nginx/conf.d/davesgaze.conf
```

Paste:

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name davesgaze.com www.davesgaze.com;

    # Admin DB uploads can reach a few hundred MB. Default (1M) would truncate.
    client_max_body_size 500M;

    # Log per-site so debugging doesn't require grepping a shared file.
    access_log /var/log/nginx/davesgaze-access.log;
    error_log  /var/log/nginx/davesgaze-error.log;

    location / {
        proxy_pass              http://127.0.0.1:3000;
        proxy_http_version      1.1;
        proxy_set_header        Host              $host;
        proxy_set_header        X-Real-IP         $remote_addr;
        proxy_set_header        X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header        X-Forwarded-Proto $scheme;
        proxy_set_header        Upgrade           $http_upgrade;
        proxy_set_header        Connection        $connection_upgrade;

        # Drive byte-range streams can sit open for a while on big videos.
        proxy_read_timeout      300s;
        proxy_send_timeout      300s;
    }
}
```

The `$connection_upgrade` variable is used by nginx for WebSocket upgrades. AL2023's default `nginx.conf` doesn't define it, so add it once in the top-level http block:

```bash
sudo nano /etc/nginx/nginx.conf
```

Inside `http { ... }`, add:

```nginx
    map $http_upgrade $connection_upgrade {
        default upgrade;
        ''      close;
    }
```

Test and reload:

```bash
sudo nginx -t
sudo systemctl reload nginx
```

Browse to `http://davesgaze.com` — the site should load over plain HTTP. (No TLS yet; that's next.)

**SELinux note.** AL2023 ships with SELinux in enforcing mode, which normally allows nginx to reach loopback but can block it in some edge configurations. If the nginx error log shows `Permission denied` connecting to `127.0.0.1:3000`:

```bash
sudo setsebool -P httpd_can_network_connect 1
```

---

## Phase 7 — TLS via Let's Encrypt

```bash
sudo certbot --nginx -d davesgaze.com -d www.davesgaze.com
```

Certbot:

1. Validates ownership of both domains via HTTP-01 challenge on port 80.
2. Requests and installs a single cert covering both names.
3. Edits `/etc/nginx/conf.d/davesgaze.conf` in place — adds a `listen 443 ssl` block and redirects HTTP to HTTPS.
4. Reloads nginx.

Verify:

```bash
curl -I https://davesgaze.com        # 200 OK (or a 302 to something)
curl -I http://davesgaze.com         # 301 Moved Permanently to https://
```

Certbot installs a systemd timer that renews certs automatically when they're within 30 days of expiry. Confirm:

```bash
sudo systemctl list-timers | grep certbot
```

---

## Phase 8 — Upload exif.db and galleries.json

Dave's Gaze is up, but the DB is empty. From your Mac, browse to `https://davesgaze.com/admin/login`, log in, and go to **Database Management** (`/admin/database`). Upload:

- `data/exif.db` from your laptop
- `data/galleries.json` from your laptop

Both files are validated before they replace the live copies, and the previous versions are archived under `data/archive/` on the server. See the Database Management panel for the archives list.

Verify by browsing the site at `https://davesgaze.com` — photos should load through the Drive proxy (URLs of the form `/drive-proxy/...`). Check the log:

```bash
pm2 logs davesgaze --lines 200 | grep -i 'warn\|error'
```

If you see `WARN` lines of the form *"no drive_file_id for ..."*, the uploaded DB was scanned without Drive credentials present. Rescan on your laptop with both `LOCAL_PHOTO_ROOT` and `GOOGLE_DRIVE_ROOT_FOLDER_ID` set, and re-upload.

---

## Phase 9 — Operational polish

**System log rotation for Dave's Gaze's own log file.** pm2 handles its own stdout/stderr, but `data/davesgaze.log` grows forever otherwise. Create `/etc/logrotate.d/davesgaze`:

```
/home/ec2-user/daves-gaze/data/davesgaze.log {
    weekly
    rotate 8
    compress
    delaycompress
    missingok
    notifempty
    copytruncate
}
```

`copytruncate` means we don't need to signal the Node process — it keeps writing to the same file descriptor; logrotate truncates the file in place after copying.

**Tighten SSH access.** While setting things up it's convenient to have port 22 open to the world; long-term, restrict it to your home/office IP or switch to SSM Session Manager (AL2023 has the SSM Agent preinstalled; attach an IAM role with `AmazonSSMManagedInstanceCore` and you can close port 22 entirely).

**Backups.** The critical state is `data/exif.db`, `data/galleries.json`, and `config/*.json`. Everything else is regenerable from `npm run build` and git. A minimal cron job rsync to S3 daily is plenty:

```bash
# Install AWS CLI on the instance if not already present
sudo dnf install -y awscli

# As ec2-user, create ~/bin/backup-davesgaze.sh:
mkdir -p ~/bin
cat > ~/bin/backup-davesgaze.sh <<'EOF'
#!/bin/bash
set -euo pipefail
cd /home/ec2-user/daves-gaze
aws s3 sync data/ s3://<your-backup-bucket>/daves-gaze/data/ \
    --exclude 'sessions/*' --exclude 'incoming/*'
aws s3 sync config/ s3://<your-backup-bucket>/daves-gaze/config/
EOF
chmod +x ~/bin/backup-davesgaze.sh

# Run nightly at 3:15 AM
crontab -e
# Add: 15 3 * * * /home/ec2-user/bin/backup-davesgaze.sh >/dev/null 2>&1
```

(Skip if you prefer EBS snapshots instead; that's a single AWS Backup plan covering the whole volume.)

---

## Phase 10 — Adding Argonauts and Scenescape

The pattern is the same as Phases 4 through 7. Abbreviated recipe for each app:

### Clone, configure, build

```bash
cd ~
git clone <argonauts-repo-url> argonauts
cd argonauts

# If the app has a .nvmrc (recommended), install that Node version and switch to it.
# Otherwise pick a version explicitly: nvm install 22 && nvm use 22
nvm install              # reads .nvmrc, installs if missing
nvm use                  # switch this shell to the app's version

# populate .env, install, build, verify it boots on its port
npm ci && npm run build
```

Make sure each app's server binds to `127.0.0.1` (not `0.0.0.0`) — nginx reaches them over loopback; they should not be directly accessible from the internet. Most Express apps default to `0.0.0.0`; grep the code for `app.listen(...)` and pass `'127.0.0.1'` as the host argument if needed.

### pm2

With nvm in play, pin each app's interpreter explicitly so pm2 records the full Node path in its dump. Otherwise pm2 remembers only "node", and when systemd replays the dump on reboot, whichever Node is on PATH at the time (possibly the wrong version) runs every app.

```bash
cd ~/argonauts
nvm use                  # switch to Argonauts' Node version
pm2 start dist/server.js --name argonauts --update-env --interpreter=$(which node)

cd ~/scenescape
nvm use                  # switch to Scenescape's Node version
pm2 start dist/server.js --name scenescape --update-env --interpreter=$(which node)

pm2 save
```

### DNS

Point all four remaining domain records at the same Elastic IP:

- `argonautsunited.com` → `<elastic-ip>`
- `pax-gallery.com` → `<elastic-ip>`
- `scenescape.com` → `<elastic-ip>`
- `thecrossroads.gallery` → `<elastic-ip>`

### nginx — one conf file per app

`/etc/nginx/conf.d/argonauts.conf`:

```nginx
server {
    listen 80;
    server_name argonautsunited.com www.argonautsunited.com;

    access_log /var/log/nginx/argonauts-access.log;
    error_log  /var/log/nginx/argonauts-error.log;

    location / {
        proxy_pass              http://127.0.0.1:4200;
        proxy_http_version      1.1;
        proxy_set_header        Host              $host;
        proxy_set_header        X-Real-IP         $remote_addr;
        proxy_set_header        X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header        X-Forwarded-Proto $scheme;
        proxy_set_header        Upgrade           $http_upgrade;
        proxy_set_header        Connection        $connection_upgrade;
    }
}
```

`/etc/nginx/conf.d/scenescape.conf` — note three domains on the same server block:

```nginx
server {
    listen 80;
    server_name pax-gallery.com      www.pax-gallery.com
                scenescape.com       www.scenescape.com
                thecrossroads.gallery www.thecrossroads.gallery;

    access_log /var/log/nginx/scenescape-access.log;
    error_log  /var/log/nginx/scenescape-error.log;

    location / {
        proxy_pass              http://127.0.0.1:8100;
        proxy_http_version      1.1;
        proxy_set_header        Host              $host;
        proxy_set_header        X-Real-IP         $remote_addr;
        proxy_set_header        X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header        X-Forwarded-Proto $scheme;
        proxy_set_header        Upgrade           $http_upgrade;
        proxy_set_header        Connection        $connection_upgrade;
    }
}
```

If you want each Scenescape domain to show different content (different branding, different home page, etc.), split this into three server blocks and have the Scenescape app inspect `req.hostname` to switch behaviour. If all three domains should show identical content, the single block above is simpler.

Reload nginx:

```bash
sudo nginx -t && sudo systemctl reload nginx
```

### TLS — one certbot run per app

```bash
# Argonauts — one cert covering apex and www
sudo certbot --nginx -d argonautsunited.com -d www.argonautsunited.com

# Scenescape — one multi-SAN cert covering all three domains + their www variants
sudo certbot --nginx \
    -d pax-gallery.com       -d www.pax-gallery.com \
    -d scenescape.com        -d www.scenescape.com \
    -d thecrossroads.gallery -d www.thecrossroads.gallery
```

Each certbot run edits the relevant `*.conf` in place to add `listen 443 ssl` and redirect HTTP to HTTPS.

---

## Upgrading an app later

The minimal update cycle for any of the three apps:

```bash
cd ~/daves-gaze
git pull
npm ci
npm run build
pm2 reload davesgaze         # zero-downtime restart
```

`pm2 reload` is preferred over `pm2 restart` — it cycles workers without dropping in-flight requests (matters less for a single-worker app but costs nothing).

If the update touched `package.json` and installed native dependencies, watch `pm2 logs` after the reload to confirm the app came back up cleanly.

---

## Quick reference

| Task                                  | Command                                                  |
|---------------------------------------|----------------------------------------------------------|
| SSH in                                | `ssh -i ~/.ssh/gallery-server-key.pem ec2-user@<ip>`     |
| Connect via mosh (if installed)       | `mosh --ssh="ssh -i ~/.ssh/gallery-server-key.pem" ec2-user@<ip>` |
| Check all apps                        | `pm2 list`                                                |
| Switch Node version in shell          | `nvm use 20` (or `nvm use` to read `.nvmrc`)              |
| Tail Dave's Gaze logs                 | `pm2 logs davesgaze`                                      |
| Reload one app after update           | `pm2 reload davesgaze`                                    |
| Check nginx config syntax             | `sudo nginx -t`                                           |
| Reload nginx after config change      | `sudo systemctl reload nginx`                             |
| Tail nginx error log for one site     | `sudo tail -f /var/log/nginx/davesgaze-error.log`         |
| Renew certs manually (normally auto)  | `sudo certbot renew`                                      |
| Check cert expiry                     | `sudo certbot certificates`                               |
| System resource usage                 | `top` or `htop` (install: `sudo dnf install -y htop`)     |
