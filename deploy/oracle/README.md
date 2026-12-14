# Deploy DineVerse on Oracle Cloud Always Free

Everything runs on **one free Oracle server in India**: the API, the database,
Redis, backups and the load balancer. Cloudflare is in front for free HTTPS,
CDN and DDoS protection. The website is on **Cloudflare Pages**, also free.

```
Phone ─► Cloudflare ─┬─► Cloudflare Pages (website, free)
                     └─► Tunnel ─► Oracle VM (Mumbai/Hyderabad)
                                    caddy ─► backend × 3 ─► Postgres + Redis
                                                            └─► nightly backup → R2
```

**Cost: ₹0/month** while you stay within Oracle's free limits
(4 ARM cores, 24 GB RAM, 200 GB disk, 10 TB traffic). The only extras are your
domain and the S3 image bucket you already pay for.

| Problem today | What this setup does instead |
|---|---|
| Neon free compute runs out → database stops → items can't be saved | Postgres runs on your own server: no compute quota, never sleeps |
| Server in USA (Oregon) → slow in India | Server in Mumbai/Hyderabad |
| One copy of the API → a crash = downtime | 3 copies; a crashed copy is restarted and the others keep serving |
| Deploys restart everything | Rolling deploy: new copies start before old ones stop (tested: 1,500 requests during a deploy, 0 failed) |

---

## Part 1 — Oracle server (≈ 30 min)

1. **Sign up** at <https://signup.cloud.oracle.com>.
   - **Home region: pick `India West (Mumbai)` or `India South (Hyderabad)`.** It can't be changed later.
   - It needs a card for verification. Always Free resources are never charged.
2. **Upgrade the account to "Pay As You Go"** (Billing → Upgrade). This is still ₹0 for Always Free
   resources, but Oracle stops reclaiming "idle" free servers, and you get server capacity much more easily.
   Then set a **budget alert of ₹1** (Billing → Budgets) so you hear about any charge at once.
3. **Create the server**: Compute → Instances → Create instance
   - Image: **Canonical Ubuntu 24.04** (aarch64)
   - Shape: **Ampere → VM.Standard.A1.Flex → 4 OCPU, 24 GB memory**
   - Boot volume: **100 GB** (keep the other 100 GB free for app 2 or growth)
   - Networking: keep the defaults, assign a public IPv4 (needed only for SSH)
   - SSH keys: **Generate a key pair** → download the private key
   - If you see **"Out of capacity"**: try another Availability Domain, or retry later. Pay As You Go fixes this most of the time.
4. **Log in** from your Mac:
   ```bash
   chmod 600 ~/Downloads/ssh-key-*.key
   ssh -i ~/Downloads/ssh-key-*.key ubuntu@<server public IP>
   ```
5. **Set up the server** (installs Docker, swap, automatic security updates and the code):
   ```bash
   curl -fsSL https://raw.githubusercontent.com/Kalpak18/dineverse/main/deploy/oracle/scripts/setup-server.sh | bash
   exit    # log out and back in once so docker works without sudo
   ```
   You don't need to open any ports in Oracle's firewall: the Cloudflare Tunnel connects outwards.

## Part 2 — Cloudflare (≈ 20 min)

1. **Move DNS to Cloudflare** (free plan): <https://dash.cloudflare.com> → Add a domain → `dine-verse.com`.
   - Cloudflare copies your current records. **Check that the MX/TXT records for email
     (Resend/Brevo) and the Vercel records are all there** before switching.
   - At **Hostinger** → Domains → DNS / Nameservers → change to the two Cloudflare nameservers shown.
   - Takes from a few minutes to a few hours. Nothing goes down while it switches.
2. **Create the tunnel**: Zero Trust → Networks → Tunnels → Create → **Cloudflared** → name `dineverse`.
   Copy the **token** (the long string after `--token`). You don't need to run their install command.
3. In the tunnel → **Public hostnames → Add**:
   - Subdomain `api`, domain `dine-verse.com`
   - Service: **HTTP** → `caddy:8081`
4. **Backups bucket**: R2 → Create bucket `dineverse-backups` → Manage R2 API tokens → Create token
   (Object Read & Write, that bucket only). Note the **Access Key ID**, **Secret**, and the
   **endpoint** `https://<account id>.r2.cloudflarestorage.com`. R2 is free up to 10 GB.

## Part 3 — Start the API

```bash
ssh -i ~/Downloads/ssh-key-*.key ubuntu@<server IP>
cd /opt/dineverse/deploy/oracle
nano .env
```

Fill in:
- `CLOUDFLARE_TUNNEL_TOKEN` (from Part 2, step 2)
- `BACKUP_S3_*` (from Part 2, step 4)
- **All app secrets: copy them from Render → dineverse-backend → Environment**
  (`JWT_SECRET`, `RESEND_API_KEY`, `AWS_*`, `S3_*`, `RAZORPAY_*`, `VAPID_*`, `GEMINI_API_KEY`, `SENTRY_DSN`).
  - **`JWT_SECRET` must be the same value** or every owner is logged out.
  - **`VAPID_*` must be the same values** or push notifications stop.
- `POSTGRES_PASSWORD` is generated for you. Leave it.

Then:
```bash
./scripts/deploy.sh
```
Check it from your Mac: <https://api.dine-verse.com/health/ready> should show `"db":"ok","redis":"ok"`.

## Part 4 — Move your data from Neon

Do this in a **quiet hour** (late night). Orders placed on the old server after the copy
would not come across.

1. Neon dashboard → your project → **Connect** → copy the connection string (the one **without** `-pooler`).
2. On the server:
   ```bash
   cd /opt/dineverse/deploy/oracle
   ./scripts/import-from-neon.sh 'postgresql://…neon.tech/neondb?sslmode=require'
   ./scripts/deploy.sh --no-pull
   ```
   The script prints the number of cafés and orders. Compare with Neon.
   - If Neon is suspended because the quota ran out, the dump can't connect. Wait for the
     monthly reset, or temporarily upgrade Neon for one day to copy the data out.

## Part 5 — Website on Cloudflare Pages

1. Cloudflare → Workers & Pages → Create → Pages → **Connect to Git** → `Kalpak18/dineverse`.
2. Build settings:
   - Root directory: `frontend`
   - Build command: `npm run build`
   - Output directory: `dist`
3. **Environment variables** (Production):
   | Name | Value |
   |---|---|
   | `VITE_API_URL` | `https://api.dine-verse.com/api` |
   | `VITE_BACKEND_URL` | `https://api.dine-verse.com` |
   | `VITE_VERCEL_ANALYTICS` | `false` |
   | `NODE_VERSION` | `20` |
   | `BACKEND_URL` | `https://api.dine-verse.com` (used by the WhatsApp/Google link previews) |

   Also copy any other `VITE_*` values from Vercel (e.g. `VITE_GOOGLE_MAPS_API_KEY`, `VITE_SENTRY_DSN`).
4. Deploy → open the `*.pages.dev` link. Test login, menu, placing an order and the kitchen screen.
5. **Custom domains** → add `www.dine-verse.com`. If Cloudflare says a record already exists, delete the old `www` record
   (the one pointing to Vercel) in DNS first, then add it again.
6. Rules → **Redirect Rules** → `dine-verse.com/*` → `https://www.dine-verse.com/${1}` (301).

## Part 6 — Switch off the old setup (after 2–3 days of everything working)

- Render → suspend `dineverse-backend`.
- Vercel → remove the domain from the project, keep the project paused as a fallback.
- Neon → keep for a week, then delete.
- UptimeRobot (free) → monitor `https://api.dine-verse.com/health/ready` every 5 min.

---

## Daily operations

| Task | Command (in `/opt/dineverse/deploy/oracle`) |
|---|---|
| Deploy latest code from GitHub | `./scripts/deploy.sh` |
| See health, memory, DB size, last backup | `./scripts/status.sh` |
| Live logs | `docker compose logs -f backend` |
| Backup right now | `docker compose exec backup backup.sh` |
| Restore a backup | `./scripts/restore.sh` (lists them) → `./scripts/restore.sh <file>` |
| Run more/fewer API copies | `./scripts/scale.sh 4` |
| Slowest database queries | `docker compose exec db psql -U dineverse -c "SELECT calls, round(mean_exec_time) ms, left(query,80) FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 10"` |

## How much can it hold?

**Menu items: storage is not a real limit.** One menu item is about 1–2 KB in the database
(the photo is in S3, not here). For a sense of scale:

| What | Rough size | 80 GB of database space holds |
|---|---|---|
| Menu item | ~2 KB | ~40 million items |
| Order with 3 items | ~3–5 KB | ~15–25 million orders |
| A café with 300 items + 50,000 orders a year | ~250 MB/year | ~300 café-years |

Your Neon problem was **compute time**, not item count. Neon's free plan gives a small
monthly CPU allowance. When it's used up, the database is suspended until the next month,
and that's when saving items failed. A Postgres on your own server has no allowance to run out.

**Traffic (estimate, not yet measured on the Oracle server):** 4 ARM cores running 3 API copies
should comfortably serve a few hundred active cafés and a few thousand phones connected at
the same time. Everyday API calls take a few milliseconds. Watch `./scripts/status.sh`: if CPU
stays above 70% at peak hours, it's time for the next step below.

## When you grow — in this order

1. **More copies:** `./scripts/scale.sh 4`. Free, takes seconds.
2. **More disk:** Oracle console → Boot volume → Edit → bigger size (online, no downtime), then
   `sudo growpart /dev/sda 1 && sudo resize2fs /dev/sda1`. Free up to 200 GB total.
3. **Bigger server:** stop the VM → Edit shape → more OCPUs/RAM. Beyond the free 4 cores/24 GB,
   Oracle A1 costs about ₹1/core/hour. Change the sizes in `.env` (`BACKEND_REPLICAS`,
   `PG_SHARED_BUFFERS` ≈ 25% of RAM, `PG_EFFECTIVE_CACHE_SIZE` ≈ 50%).
4. **Second server for the API:** the code is already multi-server ready (Redis shares live
   updates, the scheduler runs once). Run the backend on a second VM pointing at this
   server's database over Oracle's private network.
5. **Managed database** (when you have the revenue): `pg_dump` this database into
   Oracle/AWS/Neon paid Postgres and change `DATABASE_URL`. No app changes needed.

## Adding your second app

It shares the same Postgres, Redis, Caddy and tunnel. You only add its backend:

1. `git clone <app2 repo> /opt/app2`, and create `/opt/app2/.env`.
2. Create its database:
   ```bash
   docker compose exec db psql -U dineverse -c "CREATE USER app2 PASSWORD '<random>'; CREATE DATABASE app2 OWNER app2;"
   ```
3. Uncomment the `app2-backend` block in `docker-compose.yml` and the `:8082` block in `Caddyfile`.
4. In the Cloudflare tunnel, add a hostname → `http://caddy:8082`.
5. `docker compose up -d app2-backend && docker compose restart caddy`.

Its website goes on Cloudflare Pages exactly like Part 5.

## If something goes wrong

| Symptom | Check |
|---|---|
| `api.dine-verse.com` shows a Cloudflare 1033/502 error | `docker compose logs tunnel` (wrong token?) and `docker compose ps` |
| Deploy says "did not become healthy" | Nothing changed, the old version is still live. Read the printed logs. Often a missing `.env` value. |
| Backups say "no off-site copy" | Fill the `BACKUP_S3_*` values in `.env`, then `docker compose up -d backup` |
| Server rebooted | Everything starts by itself (`restart: unless-stopped`). Run `./scripts/status.sh` |
| Oracle says the instance was stopped for being idle | Upgrade to Pay As You Go (Part 1, step 2) |
