import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** New secrets are encrypted with `currentId`; every listed key still decrypts. */
export type Keyring = { currentId: string; keys: ReadonlyMap<string, Buffer> };

const ALGORITHM = 'aes-256-gcm';

export function createKeyring(env: {
  ENCRYPTION_KEY: string;
  ENCRYPTION_KEY_ID: string;
  ENCRYPTION_OLD_KEYS?: Record<string, string>;
}): Keyring {
  const entries = { ...env.ENCRYPTION_OLD_KEYS, [env.ENCRYPTION_KEY_ID]: env.ENCRYPTION_KEY };
  return {
    currentId: env.ENCRYPTION_KEY_ID,
    keys: new Map(Object.entries(entries).map(([id, key]) => [id, Buffer.from(key, 'base64')])),
  };
}

/** `context` names the record the secret belongs to: the text decrypts nowhere else (D1). */
export function encryptSecret(keyring: Keyring, plain: string, context: string): string {
  const key = keyring.keys.get(keyring.currentId);
  if (!key) throw new Error('the current encryption key is missing');
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(Buffer.from(context));
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const parts = [iv, cipher.getAuthTag(), data].map((part) => part.toString('base64'));
  return ['v1', keyring.currentId, ...parts].join(':');
}

/** Throws when the key is unknown, the context differs or the text was changed. */
export function decryptSecret(keyring: Keyring, encrypted: string, context: string): string {
  const [version, keyId = '', iv = '', tag = '', data = ''] = encrypted.split(':');
  const key = keyring.keys.get(keyId);
  if (version !== 'v1' || !key) throw new Error('the secret cannot be decrypted');
  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(iv, 'base64'), {
    authTagLength: 16,
  });
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString(
    'utf8',
  );
}
