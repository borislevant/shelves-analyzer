import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { CACHE_CONFIG } from '../config/auditConfig.js';

function ensureCacheDir() {
  if (!CACHE_CONFIG.enabled) {
    return;
  }
  fs.mkdirSync(CACHE_CONFIG.dir, { recursive: true });
}

function getCachePath(key) {
  return path.join(CACHE_CONFIG.dir, `${key}.json`);
}

function isExpired(file) {
  const ageMs = Date.now() - file.mtimeMs;
  const ttlMs = CACHE_CONFIG.ttlHours * 60 * 60 * 1000;
  return ageMs > ttlMs;
}

export function buildCacheKey(parts) {
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export function loadCachedResult(key) {
  if (!CACHE_CONFIG.enabled) {
    return null;
  }
  ensureCacheDir();
  const filePath = getCachePath(key);
  if (!fs.existsSync(filePath)) {
    return null;
  }
  const stat = fs.statSync(filePath);
  if (isExpired(stat)) {
    fs.rmSync(filePath, { force: true });
    return null;
  }
  try {
    const content = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(content);
  } catch {
    return null;
  }
}

export function saveCachedResult(key, payload) {
  if (!CACHE_CONFIG.enabled) {
    return;
  }
  ensureCacheDir();
  fs.writeFileSync(getCachePath(key), JSON.stringify(payload), 'utf-8');
}

export function migrateLegacyCacheFiles() {
  if (!CACHE_CONFIG.enabled) return;
  ensureCacheDir();
  const files = fs.readdirSync(CACHE_CONFIG.dir).filter(f => f.endsWith('.json'));
  for (const file of files) {
    const filePath = path.join(CACHE_CONFIG.dir, file);
    try {
      const data = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      const imageId = data?.audit?.image_id;
      if (!imageId) continue;
      const newKey = buildCacheKey({ imageFilename: imageId });
      const newPath = getCachePath(newKey);
      if (!fs.existsSync(newPath)) {
        fs.copyFileSync(filePath, newPath);
      }
    } catch {
      // skip corrupt files
    }
  }
}
