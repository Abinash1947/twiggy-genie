import 'dotenv/config';

const num = (v: string | undefined, d: number) => (v && !Number.isNaN(Number(v)) ? Number(v) : d);

function llm() {
  const e = process.env;
  if (e.LLM_API_KEY && e.LLM_BASE_URL) return { apiKey: e.LLM_API_KEY, baseUrl: e.LLM_BASE_URL, model: e.LLM_MODEL ?? '' };
  if (e.GEMINI_API_KEY) return { apiKey: e.GEMINI_API_KEY, baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: e.LLM_MODEL ?? 'gemini-3.8-flash' };
  if (e.GROQ_API_KEY) return { apiKey: e.GROQ_API_KEY, baseUrl: 'https://api.groq.com/openai/v1', model: e.LLM_MODEL ?? 'openai/gpt-oss-120b' };
  if (e.OPENROUTER_API_KEY) return { apiKey: e.OPENROUTER_API_KEY, baseUrl: 'https://openrouter.ai/api/v1', model: e.LLM_MODEL ?? '' };
  return null;
}

export const config = {
  port: num(process.env.PORT, 3000),
  databaseUrl: process.env.DATABASE_URL,
  pgliteDir: process.env.PGLITE_DIR ?? '.pgdata',
  production: process.env.NODE_ENV === 'production',
  llm: llm(),
  /** USD per million tokens, used only to report cost in evals. */
  price: { input: num(process.env.LLM_PRICE_IN, 0.75), output: num(process.env.LLM_PRICE_OUT, 3.75) },
  highValueThreshold: 2000,
  confirmationTtlSeconds: num(process.env.CONFIRMATION_TTL_SECONDS, 600),
  /** Multiplies the speed of the order simulator. 1 = delivered after 4 minutes. */
  simSpeed: num(process.env.SIM_SPEED, 1),
  enforceOpenHours: process.env.ENFORCE_OPEN_HOURS === 'true',
};
