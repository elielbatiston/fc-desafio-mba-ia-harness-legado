import { z } from 'zod'

// Variável vazia no .env (`PORT=`) vale o mesmo que ausente.
const comPadrao = (padrao: string) =>
  z
    .string()
    .optional()
    .transform((valor) => valor || padrao)

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: comPadrao('4000').transform(Number),
  JWT_SECRET: comPadrao('dev-secret'),
  // Qualquer valor diferente de "openai" cai no modo fake.
  AI_MODE: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  UPLOAD_DIR: comPadrao('/tmp/balcao/uploads'),
  TRIAGE_INTERVAL_MS: comPadrao('2000').transform(Number),
})

export const env = schema.parse(process.env)
