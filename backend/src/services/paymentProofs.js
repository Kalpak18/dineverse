// Payment screenshots (optional proof for "I've paid" / "Payment done").
// Stored privately under payment-proofs/<cafeId>/, shown through short-lived
// links, and deleted after 90 days (the money record itself stays).
const { PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const crypto = require('crypto');
const s3 = require('../config/s3');
const db = require('../config/database');
const logger = require('../utils/logger');

const TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic' };
const MAX_BYTES = 8 * 1024 * 1024;
const KEEP_DAYS = 90;
const configured = () => !!(process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY && process.env.S3_BUCKET_NAME);

async function presignUpload(cafeId, contentType, size) {
  if (!configured()) return { error: 'Screenshot upload is not available right now', status: 503 };
  const ext = TYPES[contentType];
  if (!ext) return { error: 'Upload a photo or screenshot (JPG, PNG, WEBP)' };
  if (!(size > 0) || size > MAX_BYTES) return { error: 'Screenshot is too large (max 8 MB)' };
  const key = `payment-proofs/${cafeId}/${crypto.randomUUID()}.${ext}`;
  const uploadUrl = await getSignedUrl(s3, new PutObjectCommand({
    Bucket: process.env.S3_BUCKET_NAME, Key: key, ContentType: contentType,
  }), { expiresIn: 300 });
  return { uploadUrl, key };
}

// Only keys we issued for this café are accepted
const validKey = (cafeId, key) => typeof key === 'string'
  && new RegExp(`^payment-proofs/${cafeId}/[0-9a-f-]{36}\\.(jpg|png|webp|heic)$`).test(key);

async function viewUrl(key) {
  if (!key || !configured()) return null;
  try {
    return await getSignedUrl(s3, new GetObjectCommand({ Bucket: process.env.S3_BUCKET_NAME, Key: key }), { expiresIn: 900 });
  } catch { return null; }
}

// Daily: delete screenshots older than 90 days, and old closed claims
async function cleanup() {
  const old = `NOW() - INTERVAL '${KEEP_DAYS} days'`;
  const { rows } = await db.query(
    `SELECT proof_key AS key FROM balance_claims WHERE proof_key IS NOT NULL AND created_at < ${old}
     UNION SELECT cafe_proof_key FROM commission_settlements WHERE cafe_proof_key IS NOT NULL AND settled_at < ${old}
     UNION SELECT admin_proof_key FROM commission_settlements WHERE admin_proof_key IS NOT NULL AND settled_at < ${old}`);
  let removed = 0;
  for (const { key } of rows) {
    try {
      if (configured()) await s3.send(new DeleteObjectCommand({ Bucket: process.env.S3_BUCKET_NAME, Key: key }));
      removed += 1;
    } catch (err) { logger.warn('proof %s not deleted: %s', key, err.message); }
  }
  await db.query(`UPDATE commission_settlements SET cafe_proof_key = NULL WHERE cafe_proof_key IS NOT NULL AND settled_at < ${old}`);
  await db.query(`UPDATE commission_settlements SET admin_proof_key = NULL WHERE admin_proof_key IS NOT NULL AND settled_at < ${old}`);
  const { rowCount } = await db.query(`DELETE FROM balance_claims WHERE status <> 'pending' AND created_at < ${old}`);
  logger.info('[Proofs] %d screenshots and %d old claims removed', removed, rowCount);
  return { removed, claims: rowCount };
}

module.exports = { presignUpload, validKey, viewUrl, cleanup, KEEP_DAYS };
