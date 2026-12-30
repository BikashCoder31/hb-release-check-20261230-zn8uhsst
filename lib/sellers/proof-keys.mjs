import { Buffer } from 'node:buffer';

/** @typedef {{ active: string, keys: Map<string, string> }} ProofKeyRing */

const unavailable = () => new Error('Private document storage is unavailable.');

/**
 * The hosted gateway and the document service must accept the same keys.
 * Never include a supplied value or a JSON parse error in diagnostics.
 * @param {string | undefined} value
 * @param {string | undefined} accountKey
 * @returns {ProofKeyRing}
 */
export function readProofKeyRing(value, accountKey) {
  if (typeof value !== 'string' || !value || value.length > 16_384) throw unavailable();
  let config;
  try { config = JSON.parse(value); } catch { throw unavailable(); }
  if (!config || Object.keys(config).length !== 2 || !Array.isArray(config.keys) || !config.keys.length)
    throw unavailable();
  const keys = new Map();
  const seen = new Set();
  for (const item of config.keys) {
    if (!item || Object.keys(item).length !== 2 || typeof item.id !== 'string' ||
        !/^[a-z0-9][a-z0-9-]{0,31}$/.test(item.id) || keys.has(item.id) ||
        typeof item.key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(item.key) ||
        Buffer.from(item.key, 'base64url').toString('base64url') !== item.key ||
        item.key === accountKey || seen.has(item.key))
      throw unavailable();
    keys.set(item.id, item.key);
    seen.add(item.key);
  }
  if (!keys.has(config.active)) throw unavailable();
  return { active: config.active, keys };
}

/** @param {ProofKeyRing} live @param {ProofKeyRing} backup */
export function proofKeyRingsMatch(live, backup) {
  return live.active === backup.active && live.keys.size === backup.keys.size &&
    [...live.keys].every(([label, value]) => backup.keys.get(label) === value);
}
