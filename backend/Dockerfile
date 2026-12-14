# DineVerse backend — works on x86 and ARM (Oracle Ampere A1).
FROM node:20-alpine

ENV NODE_ENV=production
WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY . .
RUN mkdir -p logs && chown -R node:node /app
USER node

EXPOSE 5000

# Liveness only — /health never touches the database (see app.js).
HEALTHCHECK --interval=10s --timeout=3s --start-period=40s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT:-5000}/health >/dev/null || exit 1

# startup.js runs migrations (behind an advisory lock) then boots the app.
CMD ["node", "scripts/startup.js"]
