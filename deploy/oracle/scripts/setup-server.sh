#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu 22.04/24.04 server (ARM or x86).
# Run as the default "ubuntu" user:
#   curl -fsSL https://raw.githubusercontent.com/Kalpak18/dineverse/main/deploy/oracle/scripts/setup-server.sh | bash
set -euo pipefail

REPO_URL=${REPO_URL:-https://github.com/Kalpak18/dineverse.git}
APP_DIR=${APP_DIR:-/opt/dineverse}
SWAP_GB=${SWAP_GB:-4}

echo "==> Updating system"
sudo apt-get update -y
sudo DEBIAN_FRONTEND=noninteractive apt-get upgrade -y
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y git curl ca-certificates \
  unattended-upgrades fail2ban htop ncdu jq

echo "==> Automatic security updates"
sudo dpkg-reconfigure -f noninteractive unattended-upgrades

echo "==> Timezone: Asia/Kolkata"
sudo timedatectl set-timezone Asia/Kolkata

if ! swapon --show | grep -q /swapfile; then
  echo "==> ${SWAP_GB} GB swap (safety net against out-of-memory crashes)"
  sudo fallocate -l "${SWAP_GB}G" /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
  sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

echo "==> Kernel settings for Redis/Postgres and many connections"
sudo tee /etc/sysctl.d/99-dineverse.conf >/dev/null <<'SYS'
vm.swappiness = 10
vm.overcommit_memory = 1
net.core.somaxconn = 4096
fs.file-max = 200000
SYS
sudo sysctl --system >/dev/null

if ! command -v docker >/dev/null; then
  echo "==> Installing Docker"
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER"
fi
sudo systemctl enable --now docker

echo "==> SSH: keys only (Oracle's default, enforced)"
sudo sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config
sudo systemctl reload ssh || sudo systemctl reload sshd || true

if [ ! -d "$APP_DIR/.git" ]; then
  echo "==> Cloning $REPO_URL to $APP_DIR"
  sudo mkdir -p "$APP_DIR"
  sudo chown "$USER":"$USER" "$APP_DIR"
  git clone "$REPO_URL" "$APP_DIR"
fi

cd "$APP_DIR/deploy/oracle"
[ -f .env ] || cp .env.example .env
# Fill the secrets that can be generated here, leave the rest to the owner.
grep -q '^POSTGRES_PASSWORD=$' .env && sed -i "s|^POSTGRES_PASSWORD=$|POSTGRES_PASSWORD=$(openssl rand -hex 24)|" .env
grep -q '^JWT_SECRET=$' .env && echo "NOTE: JWT_SECRET is empty — paste the SAME value Render uses, or everyone gets logged out once."

echo
echo "✅ Server ready. Next:"
echo "   1. Log out and back in (so 'docker' works without sudo)"
echo "   2. nano $APP_DIR/deploy/oracle/.env   (tunnel token, app secrets)"
echo "   3. cd $APP_DIR/deploy/oracle && ./scripts/deploy.sh"
