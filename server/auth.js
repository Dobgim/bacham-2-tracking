import {
  createHmac,
  createHash,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
} from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const COOKIE = 'wbx_admin_session';
const SESSION_SECONDS = 60 * 60 * 24 * 7;

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 64);
  return `${salt.toString('hex')}:${Buffer.from(hash).toString('hex')}`;
}

export async function verifyPassword(password, stored) {
  const [saltHex, hashHex] = String(stored || '').split(':');
  if (!saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = Buffer.from(await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function secret() {
  const value = process.env.SESSION_SECRET;
  if (!value || value.length < 32) {
    throw new ApiError(503, 'Admin login is not configured. Set a random SESSION_SECRET of at least 32 characters in Vercel.');
  }
  return value;
}

function signature(payload) {
  return createHmac('sha256', secret()).update(payload).digest('base64url');
}

function secureCookie() {
  return process.env.VERCEL === '1' || process.env.NODE_ENV === 'production' ? '; Secure' : '';
}

export function setSessionCookie(res, user) {
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(JSON.stringify({
    sub: user.id,
    email: user.email,
    iat: now,
    exp: now + SESSION_SECONDS,
  })).toString('base64url');
  const token = `${payload}.${signature(payload)}`;
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_SECONDS}${secureCookie()}`);
}

export function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureCookie()}`);
}

function cookieValue(req) {
  const cookies = String(req.headers.cookie || '').split(';');
  const row = cookies.find((part) => part.trim().startsWith(`${COOKIE}=`));
  return row ? row.trim().slice(COOKIE.length + 1) : '';
}

export function currentSession(req) {
  const token = cookieValue(req);
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  try {
    const expected = Buffer.from(signature(payload));
    const actual = Buffer.from(sig);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data.sub || !data.email || data.exp <= Date.now() / 1000) return null;
    return { id: data.sub, email: data.email };
  } catch {
    return null;
  }
}

export function loginFingerprint(email, ip) {
  return createHash('sha256').update(`${email}\0${ip}`).digest('hex');
}

export function requireSession(req) {
  const session = currentSession(req);
  if (!session) throw new ApiError(401, 'Your admin session has expired. Please sign in again.');
  return session;
}
