import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { Db } from './db.ts';
import { AppError } from './errors.ts';
import { CITIES, normalizeCity } from './geo.ts';
import { DIETS, normalizeAllergens, type Diet } from './safety.ts';

const scryptAsync = promisify(scrypt) as (p: string, s: Buffer, n: number) => Promise<Buffer>;

export interface User {
  id: number; email: string | null; name: string; diet: Diet; allergens: string[];
  budget: number; city: string; address: string; lat: number; lng: number;
}
const COLS = 'id, email, name, diet, allergens, budget, city, address, lat, lng';

export const profileSchema = z.object({
  name: z.string().trim().min(1).max(60),
  diet: z.enum(DIETS),
  allergens: z.array(z.string().max(30)).max(20).default([]),
  budget: z.number().int().min(50).max(100000).default(500),
  city: z.string().max(40),
  address: z.string().trim().max(200).default(''),
});
export const signupSchema = profileSchema.extend({
  email: z.string().trim().toLowerCase().email().max(120),
  password: z.string().min(8).max(100),
});

function place(city: string) {
  const c = normalizeCity(city);
  if (!c) throw new AppError('UNKNOWN_CITY', `Twiggy delivers in ${Object.keys(CITIES).join(', ')}.`);
  return { city: c, ...CITIES[c] };
}

async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await scryptAsync(password, salt, 64)).toString('hex')}`;
}
async function verifyPassword(password: string, stored: string) {
  const [salt, hash] = stored.split(':');
  return timingSafeEqual(await scryptAsync(password, Buffer.from(salt, 'hex'), 64), Buffer.from(hash, 'hex'));
}

export async function createUser(db: Db, input: z.input<typeof profileSchema> & { email?: string; password?: string }): Promise<User> {
  const p = profileSchema.parse(input);
  const at = place(p.city);
  const hash = input.password ? await hashPassword(input.password) : null;
  const rows = await db.query<User>(
    `INSERT INTO users (email, password_hash, name, diet, allergens, budget, city, address, lat, lng)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (email) DO NOTHING RETURNING ${COLS}`,
    [input.email ?? null, hash, p.name, p.diet, normalizeAllergens(p.allergens), p.budget, at.city,
      p.address || `${at.city} city centre`, at.lat, at.lng]);
  if (!rows[0]) throw new AppError('EMAIL_TAKEN', 'An account with this email already exists. Log in instead.', 409);
  return rows[0];
}

export async function updateProfile(db: Db, userId: number, input: unknown): Promise<User> {
  const p = profileSchema.parse(input);
  const at = place(p.city);
  const [u] = await db.query<User>(
    `UPDATE users SET name=$2, diet=$3, allergens=$4, budget=$5, city=$6, address=$7, lat=$8, lng=$9
     WHERE id=$1 RETURNING ${COLS}`,
    [userId, p.name, p.diet, normalizeAllergens(p.allergens), p.budget, at.city, p.address, at.lat, at.lng]);
  return u;
}

export async function login(db: Db, email: string, password: string): Promise<User> {
  const [row] = await db.query<User & { password_hash: string | null }>(
    `SELECT ${COLS}, password_hash FROM users WHERE email=$1`, [email.trim().toLowerCase()]);
  if (!row?.password_hash || !(await verifyPassword(password, row.password_hash)))
    throw new AppError('BAD_LOGIN', 'Email or password is wrong.', 401);
  const { password_hash: _, ...user } = row;
  return user;
}

const sha = (t: string) => createHash('sha256').update(t).digest('hex');

/** Tokens are random and only their hash is stored, so a database leak does not leak usable tokens. */
export async function issueToken(db: Db, userId: number, kind: 'session' | 'mcp' | 'eval', days = 45): Promise<string> {
  const token = `tg_${kind}_${randomBytes(24).toString('base64url')}`;
  await db.query(`INSERT INTO tokens VALUES ($1,$2,$3, now() + make_interval(days => $4))`, [sha(token), userId, kind, days]);
  return token;
}

export async function userForToken(db: Db, token: string, kinds: string[]): Promise<User | null> {
  const [u] = await db.query<User>(
    `SELECT ${COLS.split(', ').map((c) => `u.${c}`).join(', ')} FROM tokens t JOIN users u ON u.id=t.user_id
     WHERE t.token_hash=$1 AND t.expires_at > now() AND t.kind = ANY($2)`, [sha(token), kinds]);
  return u ?? null;
}

export const revokeToken = (db: Db, token: string) => db.query('DELETE FROM tokens WHERE token_hash=$1', [sha(token)]);

export async function getUser(db: Db, id: number): Promise<User> {
  const [u] = await db.query<User>(`SELECT ${COLS} FROM users WHERE id=$1`, [id]);
  if (!u) throw new AppError('NO_USER', 'User not found.', 404);
  return u;
}
