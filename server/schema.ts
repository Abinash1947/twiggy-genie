import { readFileSync } from 'node:fs';
import type { Db } from './db.ts';
import { createUser } from './auth.ts';

const DDL = `
CREATE TABLE IF NOT EXISTS restaurants (
  id text PRIMARY KEY, name text NOT NULL, city text NOT NULL, cuisine text NOT NULL, description text NOT NULL,
  lat double precision NOT NULL, lng double precision NOT NULL, rating real NOT NULL,
  open_hours text NOT NULL, is_open boolean NOT NULL, price_band int NOT NULL
);
CREATE TABLE IF NOT EXISTS dishes (
  id text PRIMARY KEY, restaurant_id text NOT NULL REFERENCES restaurants(id), name text NOT NULL,
  veg_type text NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')), jain_friendly boolean NOT NULL,
  spice_level int NOT NULL, allergens text[] NOT NULL DEFAULT '{}', price int NOT NULL CHECK (price > 0),
  prep_minutes int NOT NULL, rating real NOT NULL
);
CREATE INDEX IF NOT EXISTS dishes_restaurant ON dishes(restaurant_id);
CREATE INDEX IF NOT EXISTS restaurants_city ON restaurants(city);
CREATE TABLE IF NOT EXISTS users (
  id serial PRIMARY KEY, email text UNIQUE, password_hash text, name text NOT NULL,
  diet text NOT NULL CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
  allergens text[] NOT NULL DEFAULT '{}', budget int NOT NULL DEFAULT 500 CHECK (budget > 0),
  city text NOT NULL, address text NOT NULL DEFAULT '', lat double precision NOT NULL, lng double precision NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS tokens (
  token_hash text PRIMARY KEY, user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('session','mcp','eval')), expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS carts (
  user_id int PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, restaurant_id text REFERENCES restaurants(id),
  exclude_allergens text[] NOT NULL DEFAULT '{}', group_code text UNIQUE
);
CREATE TABLE IF NOT EXISTS cart_items (
  id serial PRIMARY KEY, user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dish_id text NOT NULL REFERENCES dishes(id), qty int NOT NULL CHECK (qty BETWEEN 1 AND 50),
  added_by text NOT NULL DEFAULT '', guest_diet text, guest_allergens text[] NOT NULL DEFAULT '{}',
  UNIQUE (user_id, dish_id, added_by)
);
CREATE TABLE IF NOT EXISTS confirmations (
  id text PRIMARY KEY, user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE, cart_hash text NOT NULL,
  total int NOT NULL, expires_at timestamptz NOT NULL, used_at timestamptz
);
CREATE TABLE IF NOT EXISTS orders (
  id text PRIMARY KEY, user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id text NOT NULL REFERENCES restaurants(id), total int NOT NULL, address text NOT NULL,
  eta_minutes int NOT NULL, confirmation_id text NOT NULL UNIQUE REFERENCES confirmations(id),
  placed_at timestamptz NOT NULL DEFAULT now(), cancelled_at timestamptz
);
CREATE INDEX IF NOT EXISTS orders_user ON orders(user_id, placed_at DESC);
CREATE TABLE IF NOT EXISTS order_items (
  id serial PRIMARY KEY, order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  dish_id text NOT NULL REFERENCES dishes(id), name text NOT NULL, price int NOT NULL, qty int NOT NULL,
  added_by text NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS conversations (
  user_id int PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, state jsonb NOT NULL
);
`;

const DEMO_PASSWORD = 'twiggy-demo-123';
/** Public test logins, listed in the README. They hold no real data. */
export async function seedDemoUsers(db: Db) {
  for (const u of [
    { email: 'demo@twiggy.test', name: 'Asha', diet: 'veg' as const, allergens: ['peanut'], city: 'Bengaluru', budget: 500 },
    { email: 'mumbai@twiggy.test', name: 'Rohan', diet: 'nonveg' as const, allergens: [], city: 'Mumbai', budget: 700 },
  ]) await createUser(db, { ...u, password: DEMO_PASSWORD }).catch((e) => { if (e.code !== 'EMAIL_TAKEN') throw e; });
}

const load = (file: string) => readFileSync(new URL(`../data/${file}`, import.meta.url), 'utf8');

/** Creates tables and loads the dataset once. Safe to run on every start. */
export async function migrateAndSeed(db: Db): Promise<void> {
  await db.exec(DDL);
  const [{ n }] = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM dishes');
  if (n >= 3000) return;
  await db.tx(async (q) => {
    await q.query(`INSERT INTO restaurants SELECT * FROM jsonb_populate_recordset(null::restaurants, $1::jsonb)
                   ON CONFLICT (id) DO NOTHING`, [load('restaurants.json')]);
    await q.query(`INSERT INTO dishes
      SELECT id, restaurant_id, name, veg_type, jain_friendly, spice_level,
             ARRAY(SELECT jsonb_array_elements_text(allergens)), price, prep_minutes, rating
      FROM jsonb_to_recordset($1::jsonb) AS x(id text, restaurant_id text, name text, veg_type text,
        jain_friendly boolean, spice_level int, allergens jsonb, price int, prep_minutes int, rating real)
      ON CONFLICT (id) DO NOTHING`, [load('dishes.json')]);
  });
}
