// Client-side end-to-end encryption (AES-256-GCM via Web Crypto).
// The derived key is kept in memory only; the server stores only ciphertext.
// Encrypted values are prefixed with "e1:" followed by base64(iv):base64(data).

let currentKey = null;
let encryptedContext = false;

const subtle = () => (typeof crypto !== 'undefined' && crypto.subtle ? crypto.subtle : null);

function toB64(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

function fromB64(b64) {
  const s = atob(b64);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return bytes.buffer;
}

export function hasKey() {
  return !!currentKey;
}

export function setKey(key) {
  currentKey = key;
}

export function clearKey() {
  currentKey = null;
}

// Whether the currently open canvas is encrypted (so encryptText is a no-op otherwise).
export function setEncryptedContext(v) {
  encryptedContext = !!v;
}

export function isEncryptedContext() {
  return encryptedContext;
}

export function randomSalt() {
  const b = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  return toB64(b.buffer);
}

export async function deriveKey(passphrase, saltB64) {
  const s = subtle();
  if (!s) throw new Error('Web Crypto is not available in this browser.');
  const material = await s.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return s.deriveKey(
    { name: 'PBKDF2', salt: fromB64(saltB64), iterations: 310000, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function encryptRaw(key, text) {
  const s = subtle();
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const cipher = await s.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(String(text)));
  return `e1:${toB64(iv)}:${toB64(cipher)}`;
}

async function decryptRaw(key, payload) {
  const s = subtle();
  const parts = payload.slice(3).split(':');
  if (parts.length !== 2) return payload;
  const plain = await s.decrypt({ name: 'AES-GCM', iv: fromB64(parts[0]) }, key, fromB64(parts[1]));
  return new TextDecoder().decode(plain);
}

// Encrypts only when the current canvas is encrypted AND a key is present.
export async function encryptText(text) {
  const s = subtle();
  if (!encryptedContext || !currentKey || !s) return String(text == null ? '' : text);
  return encryptRaw(currentKey, text);
}

// Decrypts only values that are actually encrypted (e1: prefix) with a key present.
export async function decryptText(value) {
  const s = subtle();
  const str = String(value == null ? '' : value);
  if (!str.startsWith('e1:') || !currentKey || !s) return str;
  try {
    return await decryptRaw(currentKey, str);
  } catch (e) {
    return str; // wrong/missing key — leave as-is
  }
}

export async function makeVerifier() {
  if (!currentKey) return '';
  return encryptRaw(currentKey, 'e2ee-ok');
}

export async function verifyPassphrase(key, verifier) {
  if (!verifier) return true;
  if (!verifier.startsWith('e1:')) return true;
  try {
    const plain = await decryptRaw(key, verifier);
    return plain === 'e2ee-ok';
  } catch (e) {
    return false;
  }
}
