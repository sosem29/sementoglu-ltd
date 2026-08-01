'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const multer = require('multer');
const { UPLOAD_DIR } = require('./db');

const IMAGE_PDF = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf']);
const DOCS = new Set([
  ...IMAGE_PDF,
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain',
]);

function makeUploader(prefix, allowed, sizeMb = 8) {
  return multer({
    storage: multer.diskStorage({
      destination: (req, file, cb) => cb(null, UPLOAD_DIR),
      filename: (req, file, cb) => {
        const ext = (path.extname(file.originalname) || '').toLowerCase().slice(0, 8);
        cb(null, `${prefix}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`);
      },
    }),
    limits: { fileSize: sizeMb * 1024 * 1024, files: 1 },
    fileFilter: (req, file, cb) =>
      allowed.has(file.mimetype)
        ? cb(null, true)
        : cb(new Error('Bu dosya türü kabul edilmiyor. JPG, PNG, WEBP veya PDF yükleyin.')),
  });
}

module.exports = {
  IMAGE_PDF,
  DOCS,
  receiptUpload: makeUploader('fatura', IMAGE_PDF, 8),
  documentUpload: makeUploader('belge', DOCS, 20),
};
