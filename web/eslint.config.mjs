import js from '@eslint/js'
import { defineConfig } from 'eslint/config'
import reactHooks from 'eslint-plugin-react-hooks'
import tseslint from 'typescript-eslint'

export default defineConfig(
  { ignores: ['dist'] },
  // Sem isto o ESLint ignora .jsx: por padrão ele só pega .js, .mjs, .cjs e as extensões do TypeScript.
  { files: ['**/*.jsx'] },
  // eslint-disable no código não esconde violação: é ignorado e vira aviso.
  { linterOptions: { noInlineConfig: true } },
  js.configs.recommended,
  tseslint.configs.recommended,
  reactHooks.configs.flat.recommended,
)
