/**
 * AES-GCM under a non-extractable device key.
 *
 * What this protects against: page scripts and other extensions, which cannot
 * reach the extension origin's IndexedDB. What it does not: someone who copies
 * the browser profile gets the stored key together with the ciphertext. A lock
 * under a key derived from the QUON Master Key is the later fix for that.
 */

import { kv } from "./db";

let key: Promise<CryptoKey> | null = null;

function deviceKey(): Promise<CryptoKey> {
  key ??= (async () => {
    const stored = await kv.get<CryptoKey>("device-key");
    if (stored) return stored;
    const k = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
    await kv.set("device-key", k);
    return k;
  })();
  return key;
}

export interface Sealed {
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
}

export async function seal(value: unknown): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(value));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await deviceKey(), plain);
  return { iv, data };
}

export async function open<T>(sealed: Sealed): Promise<T> {
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: sealed.iv },
    await deviceKey(),
    sealed.data,
  );
  return JSON.parse(new TextDecoder().decode(plain)) as T;
}
