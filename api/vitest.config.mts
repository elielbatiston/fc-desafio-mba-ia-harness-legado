import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // config/env.ts exige as duas, mas os testes unitários não abrem conexão nem emitem token de verdade.
    env: {
      DATABASE_URL: 'postgresql://teste-unitario-sem-banco',
      JWT_SECRET: 'segredo-ficticio-so-dos-testes-unitarios',
    },
  },
})
