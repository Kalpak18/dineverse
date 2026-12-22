const { PutObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const { v4: uuidv4 } = require('uuid');
const s3 = require('../config/s3');
const { ok, fail } = require('../utils/respond');
const asyncHandler = require('../utils/asyncHandler');

const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const MAX_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB
const URL_EXPIRY_SECONDS = 120; // presigned URL valid for 2 min

// Folder per upload type so the bucket stays organized
const FOLDERS = {
  menu_item: 'menu-items',
  logo: 'logos',
  cover: 'covers',
};

const s3Ready = () => process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY && process.env.S3_BUCKET_NAME;
const publicBase = () => process.env.S3_PUBLIC_URL
  || `https://${process.env.S3_BUCKET_NAME}.s3.${process.env.AWS_REGION || 'ap-south-1'}.amazonaws.com`;
const NOT_CONFIGURED = 'Image uploads are not configured on this server. Please set AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and S3_BUCKET_NAME.';

// A photo this café uploaded for its own menu (the bulk save accepts nothing else)
exports.isOwnMenuPhoto = (url, cafeId) =>
  typeof url === 'string' && url.startsWith(`${publicBase()}/${FOLDERS.menu_item}/${cafeId}/`) && !url.includes('..') && url.length < 500;

async function signUpload(cafeId, contentType, folder) {
  const ext = contentType.split('/')[1].replace('jpeg', 'jpg');
  // Namespace by cafeId to keep tenants' files separate
  const key = `${folder}/${cafeId}/${uuidv4()}.${ext}`;
  // ContentLength intentionally omitted — browsers set this automatically and
  // cannot override a signed Content-Length header, which breaks the PUT.
  const command = new PutObjectCommand({ Bucket: process.env.S3_BUCKET_NAME, Key: key, ContentType: contentType });
  const uploadUrl = await getSignedUrl(s3, command, { expiresIn: URL_EXPIRY_SECONDS });
  return { uploadUrl, objectUrl: `${publicBase()}/${key}`, key };
}

// POST /api/uploads/presign-batch — menu photos, up to 10 at a time
// Body: { files: [{ contentType, size }] } → { uploads: [{ uploadUrl, objectUrl }] } in the same order
const MAX_BATCH = 10;
exports.getPresignedBatch = asyncHandler(async (req, res) => {
  if (!s3Ready()) return fail(res, NOT_CONFIGURED, 503);
  const { files } = req.body;
  if (!Array.isArray(files) || !files.length || files.length > MAX_BATCH) return fail(res, `Send 1 to ${MAX_BATCH} photos at a time`);
  for (const f of files) {
    if (!ALLOWED_TYPES.includes(f?.contentType)) return fail(res, `Unsupported file type. Allowed: ${ALLOWED_TYPES.join(', ')}`);
    if (!(f.size > 0) || f.size > MAX_SIZE_BYTES) return fail(res, `File too large. Maximum size is ${MAX_SIZE_BYTES / 1024 / 1024} MB`);
  }
  ok(res, { uploads: await Promise.all(files.map((f) => signUpload(req.cafeId, f.contentType, FOLDERS.menu_item))) });
});

/**
 * POST /api/uploads/presign
 * Body: { contentType, size, uploadType }
 * uploadType: 'menu_item' | 'logo' | 'cover'
 *
 * Returns: { uploadUrl, objectUrl, key }
 */
exports.getPresignedUrl = asyncHandler(async (req, res) => {
  // Fail fast if S3 is not configured — avoids a cryptic AWS SDK crash
  if (!s3Ready()) return fail(res, NOT_CONFIGURED, 503);

  const { contentType, size, uploadType = 'menu_item' } = req.body;

  if (!contentType || !ALLOWED_TYPES.includes(contentType)) {
    return fail(res, `Unsupported file type. Allowed: ${ALLOWED_TYPES.join(', ')}`);
  }

  if (!size || size > MAX_SIZE_BYTES) {
    return fail(res, `File too large. Maximum size is ${MAX_SIZE_BYTES / 1024 / 1024} MB`);
  }

  const VALID_UPLOAD_TYPES = ['menu_item', 'logo', 'cover'];
  if (!VALID_UPLOAD_TYPES.includes(uploadType)) {
    return fail(res, `Invalid upload type. Allowed: ${VALID_UPLOAD_TYPES.join(', ')}`);
  }

  const folder = FOLDERS[uploadType];
  ok(res, await signUpload(req.cafeId, contentType, folder));
});
