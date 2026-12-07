const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const config = require('../config');

function absolute(relativePath) {
  if (!relativePath) return null;
  const full = path.resolve(config.storageDir, relativePath);
  if (!full.startsWith(path.resolve(config.storageDir))) return null;
  return full;
}

function url(relativePath) {
  return `/storage/${String(relativePath).replace(/^\/+/, '')}`;
}

async function ensureDir(relativeDir) {
  await fsp.mkdir(path.resolve(config.storageDir, relativeDir), { recursive: true });
}

async function write(relativePath, buffer) {
  const full = absolute(relativePath);
  await fsp.mkdir(path.dirname(full), { recursive: true });
  await fsp.writeFile(full, buffer);
  return relativePath;
}

async function remove(relativePath) {
  const full = absolute(relativePath);
  if (!full) return;
  try {
    await fsp.unlink(full);
  } catch {
    /* already gone */
  }
}

function exists(relativePath) {
  const full = absolute(relativePath);
  return Boolean(full && fs.existsSync(full));
}

function read(relativePath) {
  const full = absolute(relativePath);
  return full && fs.existsSync(full) ? fs.readFileSync(full) : null;
}

module.exports = { absolute, url, ensureDir, write, remove, exists, read };
