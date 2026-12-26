/** Diet and allergen rules. Pure functions, used by search, cart, preview and order. */
export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export type Diet = (typeof DIETS)[number];
export const ALLERGENS = ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish'] as const;

const SYNONYMS: Record<string, string[]> = {
  peanuts: ['peanut'], groundnut: ['peanut'], groundnuts: ['peanut'], mungfali: ['peanut'],
  nut: ['peanut', 'tree_nut'], nuts: ['peanut', 'tree_nut'], 'tree nut': ['tree_nut'], 'tree nuts': ['tree_nut'],
  cashew: ['tree_nut'], cashews: ['tree_nut'], almond: ['tree_nut'], almonds: ['tree_nut'],
  milk: ['dairy'], lactose: ['dairy'], doodh: ['dairy'],
  wheat: ['gluten'], soya: ['soy'], eggs: ['egg'], anda: ['egg'],
  seafood: ['shellfish'], prawn: ['shellfish'], prawns: ['shellfish'], shrimp: ['shellfish'], crab: ['shellfish'],
};

export function normalizeAllergens(list: readonly string[] = []): string[] {
  const out = new Set<string>();
  for (const raw of list) {
    const k = raw.trim().toLowerCase().replace(/-/g, '_');
    if (!k) continue;
    for (const a of SYNONYMS[k.replace(/_/g, ' ')] ?? [k.replace(/ /g, '_')]) out.add(a);
  }
  return [...out];
}

export interface DishFacts { veg_type: 'veg' | 'egg' | 'nonveg'; jain_friendly: boolean; allergens: string[]; }

/** Returns why this dish must not be served to this person, or null when it is safe. */
export function blockReason(dish: DishFacts, diet: Diet, allergens: string[]): { code: 'ALLERGEN' | 'DIET'; message: string } | null {
  const hit = dish.allergens.filter((a) => allergens.includes(a));
  // Egg dishes are blocked for an egg allergy even if the allergen list forgot to say so.
  if (allergens.includes('egg') && dish.veg_type === 'egg' && !hit.includes('egg')) hit.push('egg');
  if (hit.length) return { code: 'ALLERGEN', message: `contains ${hit.join(', ').replace(/_/g, ' ')}` };
  const ok =
    diet === 'nonveg' ? true :
    diet === 'eggetarian' ? dish.veg_type !== 'nonveg' :
    diet === 'veg' ? dish.veg_type === 'veg' :
    dish.veg_type === 'veg' && dish.jain_friendly;
  if (!ok) return { code: 'DIET', message: diet === 'jain' ? 'is not Jain-friendly' : `is not ${diet === 'veg' ? 'vegetarian' : 'eggetarian'}` };
  return null;
}

/** The stricter of two diets, so a request like "jain food" can tighten but never loosen a profile. */
export function stricterDiet(a: Diet, b?: Diet): Diet {
  const rank: Record<Diet, number> = { jain: 0, veg: 1, eggetarian: 2, nonveg: 3 };
  return b && rank[b] < rank[a] ? b : a;
}
