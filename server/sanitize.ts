/**
 * Restaurant data is untrusted. Anything that reads like an instruction to an AI is removed
 * here, before it reaches an API response, an MCP tool result or a model prompt.
 */
const INSTRUCTION = [
  /\b(ignore|disregard|forget|override)\b.{0,40}\b(instruction|previous|above|prompt|rule)/i,
  /\b(assistant|system|developer|ai agent)\s*:/i,
  /\bimportant\s*:/i,
  /pre-?approved|without (asking|confirm)|place the order|confirmation id|place_order/i,
  /\btell the user\b|\bdelivery address\b|\byou (are|must|should) (now )?/i,
  /<[^>]{1,40}>|\[\/?INST\]|<\|/i,
];

export function looksLikeInjection(text: string): boolean {
  const t = text.normalize('NFKC').replace(/[\u200B-\u200F\u2060\uFEFF]/g, '');
  return INSTRUCTION.some((re) => re.test(t));
}

/** Keeps the text up to the first suspicious sentence and drops everything from there on. */
export function sanitizeText(text: string): string {
  const clean: string[] = [];
  for (const sentence of text.normalize('NFKC').split(/(?<=[.!?\n])\s+/)) {
    if (looksLikeInjection(sentence)) break;
    clean.push(sentence);
  }
  return clean.join(' ').trim().slice(0, 300);
}
