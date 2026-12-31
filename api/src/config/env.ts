import { z } from 'zod'

// Variável vazia no .env (`PORT=`) vale o mesmo que ausente.
const comPadrao = (padrao: string) =>
  z
    .string()
    .optional()
    .transform((valor) => valor || padrao)

const JWT_SECRET_INVALIDO = 'JWT_SECRET ausente ou com menos de 32 caracteres. O README mostra como gerar um.'

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: comPadrao('4000').transform(Number),
  // Sem padrão, em nenhum ambiente: quem conhece o segredo forja token de admin (gate G11).
  JWT_SECRET: z.string({ error: JWT_SECRET_INVALIDO }).min(32, JWT_SECRET_INVALIDO),
  // Qualquer valor diferente de "openai" cai no modo fake.
  AI_MODE: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  UPLOAD_DIR: comPadrao('/tmp/balcao/uploads'),
  TRIAGE_INTERVAL_MS: comPadrao('2000').transform(Number),
})

export const env = schema.parse(process.env)
