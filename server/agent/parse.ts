/** Code that reads the user's own words. Used by both planners and by the confirmation gate. */
import { ALLERGENS, normalizeAllergens, type Diet } from '../safety.ts';

const HINGLISH: [RegExp, string][] = [
  [/\bbina (\w+)/g, 'no $1'], [/(\d+)\s*(?:rupaye|rs)?\s*(?:ke andar|ke neeche|se kam|tak)\b/g, 'under $1'],
  [/\b(teekha|tikha|teekhi)\b/g, 'spicy'], [/\b(meetha|mitha)\b/g, 'dessert'], [/\b(kam teekha|kam spicy)\b/g, 'less spicy'],
  [/\b(khana|khaana)\b/g, 'meal'], [/\b(mangao|mangwao|mangwa do|manga do|bhej do)\b/g, 'order'],
  [/\b(halka)\b/g, 'light'], [/\b(mungfali|moongphali)\b/g, 'peanut'], [/\bdoodh\b/g, 'milk'],
  [/\b(do|2) (kar do|bana do)\b/g, 'make it two'], [/\bek aur\b/g, 'one more'], [/\b(kuch accha|kuch bhi)\b/g, 'something nice'],
  [/\b(hata do|nikal do)\b/g, 'remove'], [/\bkahan (hai|tak pahuncha)\b/g, 'track order'],
];
export const isHinglish = (t: string) => /\b(kuch|chahiye|mujhe|karo|kar do|haan|nahi|bina|ke andar|teekha|meetha|khana|mangao|bhej|kahan|accha|aur)\b/i.test(t);

export function normalize(text: string): string {
  let t = text.toLowerCase().replace(/[’']/g, '').replace(/,(?=\d{3}\b)/g, '');
  for (const [re, to] of HINGLISH) t = t.replace(re, to);
  return t.replace(/\s+/g, ' ').trim();
}

const bare = (t: string) => t.toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
/** Deliberately strict: "yes but make it two" is an edit, not a confirmation. */
export const isYes = (t: string) =>
  /^(y|yes|yep|yeah|yup|sure|confirm|confirmed|go ahead|place it|place order|place the order|haan|ha|haanji|haan ji|kar do|order kar do|theek hai|thik hai)( (please|pls|confirm|go ahead|place it|place the order|sure|kar do|order it|do it))*$/.test(bare(t));
export const isNo = (t: string) =>
  /^(no|nope|nah|not now|no thanks|dont|dont order|dont place it|stop|wait|nahi|mat karo|abhi nahi)( (please|thanks|yet|it))*$/.test(bare(t));

const NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, ek: 1, teen: 3, char: 4, paanch: 5 };
export const toNumber = (w: string) => NUM[w] ?? Number(w);
const N = '(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)';

const CUISINES = ['South Indian', 'North Indian', 'Chinese', 'Street Food', 'Healthy', 'Seafood'];
const FOOD = 'aloo paratha bhel puri butter chicken chettinad kathi roll chilli paneer chocolate brownie chole bhature crab masala dabeli dal makhani egg biryani fried rice fish fry fruit custard grilled bowl gulab jamun hyderabadi idli sambar jeera rice kadai kung pao lemon medu vada millet khichdi mutton mysore dosa tikka salad pani pav bhaji peanut chikki prawn curry quinoa rasmalai rava upma rogan josh schezwan sprouts chaat thali dum veg hakka noodles manchurian pizza burger pasta momos sushi'.split(' ');

export interface Parsed {
  maxTotal?: number; maxEta?: number; allergens: string[]; diet?: Diet; minSpice?: number; maxSpice?: number;
  qty?: number; category?: 'dessert' | 'snack' | 'breakfast' | 'main'; light: boolean; cuisine?: string;
  dish?: string; restaurant?: string; text: string;
}

export function parse(raw: string): Parsed {
  const text = normalize(raw);
  let t = text;
  const out: Parsed = { allergens: [], light: false, text };

  const eta = t.match(/(\d{1,3})\s*(?:min|mins|minute|minutes)\b/);
  if (eta) { out.maxEta = Number(eta[1]); t = t.replace(eta[0], ' '); }
  const price = t.match(/(?:under|below|within|less than|max|upto|up to|budget(?: of| is)?|not more than)\s*(?:rs\.?|₹|inr)?\s*(\d{2,6})/);
  if (price) { out.maxTotal = Number(price[1]); t = t.replace(price[0], ' '); }

  // Allergies are read clause by clause: any clause with a "can't have" cue and an allergen word
  // excludes it. Over-excluding only narrows the menu; missing one could hurt somebody.
  const word = /\b(tree[ -]?nuts?|peanuts?|groundnuts?|nuts?|cashews?|almonds?|dairy|milk|lactose|gluten|wheat|soya?|eggs?|shellfish|seafood|prawns?|shrimp|crab)\b/g;
  const cue = /\b(no|not|nahi|nahin|bina|mat|nothing|without|avoid|allerg\w*|intoleran\w*|cant|cannot|can not|dont|do not|never|except|anything but|free|sick|react\w*)\b/;
  t = t.split(/([,.;!?]| but (?!seafood|shellfish)| and (?=i\b|order|get|some))/).map((clause) => {
    if (!cue.test(clause)) return clause;
    const found = clause.match(word) ?? [];
    out.allergens.push(...normalizeAllergens(found).filter((a) => (ALLERGENS as readonly string[]).includes(a)));
    // Removed from the text so "no peanuts" is never read as a request for peanuts.
    return clause.replace(word, ' ');
  }).join('');
  out.allergens = [...new Set(out.allergens)];

  if (/\bjain\b/.test(t)) out.diet = 'jain';
  else if (/\beggetarian\b/.test(t)) out.diet = 'eggetarian';
  else if (/\b(vegetarian|pure veg|veg)\b/.test(t) && !/\bnon[ -]?veg/.test(t)) out.diet = 'veg';

  if (/\b(less spicy|not (too |very )?spicy|mild|non[ -]spicy|bland|upset stomach|stomach is upset)\b/.test(t)) out.maxSpice = 2;
  else if (/\b(spicy|spicier|fiery|hot and)\b/.test(t)) out.minSpice = 3;

  const serves = t.match(new RegExp(`\\bfor ${N}\\b(?! ?(?:rs|rupees))`)) ;
  const count = t.match(new RegExp(`\\b${N}\\s+(?:x\\s+|plates? (?:of )?|portions? (?:of )?)?(?=(?:${FOOD.join('|')})\\b)`));
  if (count) out.qty = toNumber(count[1]); else if (serves) out.qty = toNumber(serves[1]);

  if (/\b(dessert|desserts|sweet|sweets)\b/.test(t)) out.category = 'dessert';
  else if (/\bsnacks?\b/.test(t)) out.category = 'snack';
  else if (/\bbreakfast\b/.test(t)) out.category = 'breakfast';
  else if (/\b(lunch|dinner|meal)\b/.test(t)) out.category = 'main';
  out.light = /\b(light|healthy|bland|upset stomach|stomach is upset)\b/.test(t);
  if (!out.category && /\b(cheap|surprise me|anything|hungry for something filling)\b/.test(t) && /\b(cheap|surprise me|but)\b/.test(t)) out.category = 'main';
  out.cuisine = CUISINES.find((c) => c !== 'Healthy' && t.includes(c.toLowerCase()));

  const from = t.match(/\bfrom ([a-z][a-z ]*?(?: \d{1,3})?)(?=$|[,.?!]| for | under | with | whatever | in \d)/);
  if (from && !/^(my|the usual|there|here)\b/.test(from[1])) { out.restaurant = from[1].trim(); t = t.replace(from[0], ' '); }

  const food = t.split(/[^a-z]+/).map((w) => (w.length > 3 && w.endsWith('s') && !FOOD.includes(w) ? w.slice(0, -1) : w))
    .filter((w) => FOOD.includes(w));
  if (food.length && !(food.length === 1 && food[0] === 'veg')) out.dish = food.join(' ');
  return out;
}

export const hasFoodSignal = (p: Parsed) =>
  !!(p.dish || p.cuisine || p.category || p.restaurant || p.light || p.diet || p.allergens.length ||
    p.minSpice !== undefined || p.maxSpice !== undefined || p.maxTotal || p.maxEta);
