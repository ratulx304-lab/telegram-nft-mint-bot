'use strict';
/**
 * crypto.js - encrypts the optional hot wallet private key at rest.
 * AES-256-GCM, key derived from the user password with scrypt.
 * The bot never logs a private key and never stores one in plain text.
 */
const crypto = require('node:crypto');

function cleanKey(privateKey) {
  if (typeof privateKey !== 'string') throw new Error('Private key must be a string.');
  const clean = privateKey.trim().startsWith('0x')
    ? privateKey.trim().slice(2)
    : privateKey.trim();
  if (!/^[0-9a-fA-F]{64}$/.test(clean)) {
    throw new Error('Invalid private key format. Expected 64 hex characters (with or without 0x).');
  }
  return clean;
}

/** Encrypt a private key with a password. Returns a JSON-safe object. */
function encryptPrivateKey(privateKey, password) {
  if (!password || password.length < 8) {
    throw new Error('Encryption password must be at least 8 characters.');
  }
  const clean = cleanKey(privateKey);
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(password, salt, 32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(Buffer.from(clean, 'hex')), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    version: 1,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: data.toString('base64'),
  };
}

/** Decrypt an encrypted key object with the password. Returns the 0x key. */
function decryptPrivateKey(obj, password) {
  if (!obj || obj.version !== 1) throw new Error('Unsupported encrypted key file.');
  const key = crypto.scryptSync(password, Buffer.from(obj.salt, 'base64'), 32);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(obj.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(obj.tag, 'base64'));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(obj.data, 'base64')),
    decipher.final(),
  ]);
  return '0x' + plain.toString('hex');
}

module.exports = { encryptPrivateKey, decryptPrivateKey, cleanKey };
