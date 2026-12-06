// AES-256-GCM for API keys and the optional saved passwords. The encryption key
// comes from JOBPILOT_SECRET_KEY, or else from a key file outside the project
// (~/.config/jobpilot/secret.key, mode 600). It is never stored in data/.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function loadSecretKey({ env = process.env, keyFile = path.join(os.homedir(), '.config', 'jobpilot', 'secret.key') } = {}) {
  if (env.JOBPILOT_SECRET_KEY) return createHash('sha256').update(env.JOBPILOT_SECRET_KEY).digest();
  if (!existsSync(keyFile)) {
    mkdirSync(path.dirname(keyFile), { recursive: true, mode: 0o700 });
    writeFileSync(keyFile, randomBytes(32).toString('base64') + '\n', { mode: 0o600 });
  }
  return createHash('sha256').update(readFileSync(keyFile, 'utf8').trim()).digest();
}

export function createSecrets(key) {
  return {
    seal(plain) {
      if (!plain) return '';
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
      return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), body.toString('base64')].join(':');
    },
    open(sealed) {
      if (!sealed) return '';
      const [version, iv, tag, body] = String(sealed).split(':');
      if (version !== 'v1') throw new Error('unknown_secret_format');
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
      decipher.setAuthTag(Buffer.from(tag, 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8');
    },
  };
}

// Shown in the UI instead of the key itself.
export const maskSecret = (plain) => (plain ? `••••${String(plain).slice(-4)}` : '');
