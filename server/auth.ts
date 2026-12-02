import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import nodemailer from 'nodemailer';
import type { Request, Response, NextFunction } from 'express';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '..', '.data');
const STORE_PATH = path.resolve(DATA_DIR, 'auth-store.json');

// Ephemeral fallback key if SESSION_SECRET is not provided in environment
const RUNTIME_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const ENCRYPTION_KEY = crypto.createHash('sha256').update(RUNTIME_SECRET).digest();

export interface RegisteredUser {
  email: string;
  name: string;
  active: boolean;
  createdAt: number;
  lastLoginAt?: number;
}

export interface PendingOtp {
  email: string;
  codeHash: string;
  encryptedPreview?: string; // Stored only when SMTP is not configured, readable only by Admin
  expiresAt: number;
  attempts: number;
  createdAt: number;
}

export interface AuthSettings {
  adminPasswordHash?: string;
  accessPasswordEnabled: boolean;
  accessPasswordHash?: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  smtpUser?: string;
  smtpPassEncrypted?: string;
  smtpFrom?: string;
}

interface AuthStoreData {
  users: RegisteredUser[];
  pendingOtps: PendingOtp[];
  settings: AuthSettings;
}

const DEFAULT_STORE: AuthStoreData = {
  users: [],
  pendingOtps: [],
  settings: {
    accessPasswordEnabled: false,
  },
};

function ensureStoreFile() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(STORE_PATH)) {
    fs.writeFileSync(STORE_PATH, JSON.stringify(DEFAULT_STORE, null, 2), 'utf8');
  }
}

const REMOTE_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const REMOTE_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const REMOTE_KEY = 'polyvoice:auth-store';
const USE_REMOTE = Boolean(REMOTE_URL && REMOTE_TOKEN);

let cache: AuthStoreData | null = null;
let dirty = false;

function normalizeStore(parsed: any): AuthStoreData {
  return {
    users: Array.isArray(parsed?.users) ? parsed.users : [],
    pendingOtps: Array.isArray(parsed?.pendingOtps) ? parsed.pendingOtps : [],
    settings: {
      accessPasswordEnabled: Boolean(parsed?.settings?.accessPasswordEnabled),
      adminPasswordHash: parsed?.settings?.adminPasswordHash,
      accessPasswordHash: parsed?.settings?.accessPasswordHash,
      smtpHost: parsed?.settings?.smtpHost,
      smtpPort: parsed?.settings?.smtpPort,
      smtpSecure: parsed?.settings?.smtpSecure,
      smtpUser: parsed?.settings?.smtpUser,
      smtpPassEncrypted: parsed?.settings?.smtpPassEncrypted,
      smtpFrom: parsed?.settings?.smtpFrom,
    },
  };
}

/** Load the store from Upstash/Vercel KV (when configured) into memory. Call once per request. */
export async function loadAuthStore(): Promise<void> {
  if (!USE_REMOTE) return;
  try {
    const r = await fetch(`${REMOTE_URL}/get/${REMOTE_KEY}`, {
      headers: { Authorization: `Bearer ${REMOTE_TOKEN}` },
    });
    const body: any = await r.json();
    cache = normalizeStore(body?.result ? JSON.parse(body.result) : null);
  } catch (err) {
    console.error('loadAuthStore failed', err);
    cache = normalizeStore(null);
  }
  dirty = false;
}

/** Persist the in-memory store to Upstash/Vercel KV if it changed. */
export async function flushAuthStore(): Promise<void> {
  if (!USE_REMOTE || !dirty || !cache) return;
  dirty = false;
  try {
    await fetch(`${REMOTE_URL}/set/${REMOTE_KEY}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${REMOTE_TOKEN}` },
      body: JSON.stringify(cache),
    });
  } catch (err) {
    console.error('flushAuthStore failed', err);
  }
}

export function readAuthStore(): AuthStoreData {
  if (USE_REMOTE) {
    return normalizeStore(cache ? JSON.parse(JSON.stringify(cache)) : null);
  }
  ensureStoreFile();
  try {
    return normalizeStore(JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')));
  } catch {
    return { ...DEFAULT_STORE, settings: { ...DEFAULT_STORE.settings } };
  }
}

export function writeAuthStore(data: AuthStoreData) {
  const now = Date.now();
  // Prune expired OTPs on write
  const pruned: AuthStoreData = {
    ...data,
    pendingOtps: data.pendingOtps.filter((o) => o.expiresAt > now),
  };
  if (USE_REMOTE) {
    cache = pruned;
    dirty = true;
    return;
  }
  ensureStoreFile();
  fs.writeFileSync(STORE_PATH, JSON.stringify(pruned, null, 2), 'utf8');
}

// --- Password & Code Hashing (scrypt) ---

export function hashSecret(secret: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(secret, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifySecret(secret: string, storedHash: string | undefined): boolean {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  try {
    const keyBuf = Buffer.from(keyHex, 'hex');
    const derivedBuf = crypto.scryptSync(secret, salt, 64);
    if (keyBuf.length !== derivedBuf.length) return false;
    return crypto.timingSafeEqual(keyBuf, derivedBuf);
  } catch {
    return false;
  }
}

function timingSafeComparePlain(input: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(input).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

// --- Symmetric Encryption for Admin-only preview / SMTP password at rest ---

function encryptText(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptText(payload: string | undefined): string {
  if (!payload) return '';
  const parts = payload.split(':');
  if (parts.length !== 3) return '';
  try {
    const iv = Buffer.from(parts[0], 'hex');
    const tag = Buffer.from(parts[1], 'hex');
    const encrypted = Buffer.from(parts[2], 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

// --- Admin Passcode Checks ---

export function isEnvAdminPasscodeConfigured(): boolean {
  return Boolean(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim().length > 0);
}

export function needsAdminSetup(): boolean {
  if (isEnvAdminPasscodeConfigured()) return false;
  const store = readAuthStore();
  return !store.settings.adminPasswordHash;
}

export function verifyAdminPassword(candidate: string): boolean {
  if (!candidate) return false;
  if (isEnvAdminPasscodeConfigured()) {
    return timingSafeComparePlain(candidate, process.env.ADMIN_PASSCODE!.trim());
  }
  const store = readAuthStore();
  return verifySecret(candidate, store.settings.adminPasswordHash);
}

// --- Bearer Token Signing & Verification ---

export interface SessionPayload {
  sub: string;
  role: 'user' | 'admin';
  name?: string;
  iat: number;
  exp: number;
}

export function signSessionToken(payload: Omit<SessionPayload, 'iat' | 'exp'>): string {
  const now = Date.now();
  const full: SessionPayload = {
    ...payload,
    iat: now,
    exp: now + 24 * 60 * 60 * 1000, // 24 hours
  };
  const encoded = Buffer.from(JSON.stringify(full)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', RUNTIME_SECRET)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string | undefined): SessionPayload | null {
  if (!token || !token.includes('.')) return null;
  const [encoded, sig] = token.split('.');
  if (!encoded || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', RUNTIME_SECRET)
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (!payload.exp || payload.exp < Date.now()) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

// --- Express Auth Middlewares ---

export interface AuthenticatedRequest extends Request {
  auth?: SessionPayload;
}

function extractBearerToken(req: Request): string | undefined {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return undefined;
  return authHeader.slice(7).trim();
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const token = extractBearerToken(req);
  const session = verifySessionToken(token);
  if (!session) {
    return res.status(401).json({ error: 'Sesi login tidak valid atau telah berakhir. Silakan masuk kembali.' });
  }

  if (session.role === 'user') {
    const store = readAuthStore();
    const user = store.users.find((u) => u.email === session.sub);
    if (!user || !user.active) {
      return res.status(403).json({ error: 'Akses akun email Anda tidak aktif atau telah dicabut oleh Admin.' });
    }
  }

  req.auth = session;
  return next();
}

export function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const token = extractBearerToken(req);
  const session = verifySessionToken(token);
  if (!session || session.role !== 'admin') {
    return res.status(403).json({ error: 'Akses ditolak. Diperlukan hak akses Admin.' });
  }
  req.auth = session;
  return next();
}

// --- SMTP Email Sender ---

export function getResolvedSmtpConfig() {
  const store = readAuthStore();
  const envHost = process.env.SMTP_HOST?.trim();
  const envUser = process.env.SMTP_USER?.trim();
  const envPass = process.env.SMTP_PASS?.trim();
  const envPort = process.env.SMTP_PORT ? Number(process.env.SMTP_PORT) : undefined;
  const envFrom = process.env.SMTP_FROM?.trim();

  if (envHost && envUser && envPass) {
    return {
      configured: true,
      source: 'env' as const,
      host: envHost,
      port: envPort || 587,
      secure: (envPort || 587) === 465,
      user: envUser,
      pass: envPass,
      from: envFrom || envUser,
    };
  }

  const storedPass = decryptText(store.settings.smtpPassEncrypted);
  if (store.settings.smtpHost && store.settings.smtpUser && storedPass) {
    const port = store.settings.smtpPort || 587;
    return {
      configured: true,
      source: 'admin' as const,
      host: store.settings.smtpHost,
      port,
      secure: store.settings.smtpSecure ?? port === 465,
      user: store.settings.smtpUser,
      pass: storedPass,
      from: store.settings.smtpFrom || store.settings.smtpUser,
    };
  }

  return {
    configured: false,
    source: 'none' as const,
    host: store.settings.smtpHost || '',
    port: store.settings.smtpPort || 587,
    secure: store.settings.smtpSecure ?? false,
    user: store.settings.smtpUser || '',
    pass: '',
    from: store.settings.smtpFrom || '',
  };
}

export async function sendUniqueCodeEmail(toEmail: string, code: string): Promise<{ sent: boolean; error?: string }> {
  const smtp = getResolvedSmtpConfig();
  if (!smtp.configured) {
    return { sent: false, error: 'SMTP_NOT_CONFIGURED' };
  }

  try {
    const transporter = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      auth: {
        user: smtp.user,
        pass: smtp.pass,
      },
    });

    await transporter.sendMail({
      from: smtp.from,
      to: toEmail,
      subject: `Kode Unik Masuk SuaraGlobal: ${code}`,
      text: `Halo,\n\nBerikut adalah kode unik verifikasi Anda untuk masuk ke aplikasi SuaraGlobal:\n\nKODE UNIK: ${code}\n\nKode ini berlaku selama 10 menit. Jangan bagikan kode ini kepada siapa pun.\n`,
      html: `
        <div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:16px;background:#ffffff;">
          <h2 style="color:#4338ca;margin-top:0;">Verifikasi Masuk SuaraGlobal</h2>
          <p style="color:#334155;font-size:14px;line-height:1.6;">
            Gunakan kode unik berikut untuk membuka akses aplikasi dengan email <strong>${toEmail.replace(/</g, '&lt;')}</strong>:
          </p>
          <div style="margin:20px 0;padding:16px;background:#eef2ff;border-radius:12px;text-align:center;">
            <span style="font-size:28px;font-weight:800;letter-spacing:6px;color:#312e81;font-family:monospace;">${code}</span>
          </div>
          <p style="color:#64748b;font-size:12px;">
            Kode unik ini berlaku selama 10 menit dan hanya dapat digunakan satu kali.
          </p>
        </div>
      `,
    });

    return { sent: true };
  } catch (err: any) {
    console.error('SMTP email send failed:', err?.message);
    return { sent: false, error: err?.message || 'Gagal mengirim email' };
  }
}

export function generateUniqueOtpCode(): string {
  // Easy-to-read alphanumeric characters without ambiguous 0/O/1/I
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += alphabet[crypto.randomInt(0, alphabet.length)];
  }
  return code;
}

export function normalizeEmail(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}

export function encryptSensitiveValue(val: string): string {
  return encryptText(val);
}

export function decryptSensitiveValue(val: string | undefined): string {
  return decryptText(val);
}
