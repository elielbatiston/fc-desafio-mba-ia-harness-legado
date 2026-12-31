import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // config/env.ts exige DATABASE_URL, mas os testes unitários não abrem conexão.
    env: { DATABASE_URL: 'postgresql://teste-unitario-sem-banco' },
  },
})
