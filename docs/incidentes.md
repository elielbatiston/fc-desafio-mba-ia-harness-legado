# Registro de incidentes

Erros reais dos agentes que trabalharam neste repositório e a mudança no harness que impede cada um de se repetir.

Entrada nova vai no fim, com o que aconteceu, a mudança no harness e o hash do commit dela.

## 1. O gate de tipos aceitava erro escondido por comentário

**O que aconteceu.** O agente (Claude Code) montou os gates de tipos (G1) e de lint (G2) e escreveu no `CLAUDE.md` que o lint barrava comentário de supressão. Não conferiu todas as formas. O lint barra `@ts-ignore` e `@ts-nocheck`, mas a configuração recomendada do `typescript-eslint` aceita `@ts-expect-error` quando ele vem com uma descrição. Com isso, este código não era acusado nem pela G1 nem pela G2:

```ts
// @ts-expect-error motivo bem descrito aqui
export const total: number = 'x'
```

O kit de violações passava inteiro, porque não testa esse caso. O erro só apareceu numa revisão que plantou violações escritas de outras formas. Nenhum comentário desses chegou a entrar no código.

**Mudança no harness.** A G1, em `scripts/gates.mjs`, agora acusa `@ts-expect-error` (com ou sem descrição), `@ts-ignore` e `@ts-nocheck`, em qualquer tipo de comentário de `api/` e de `web/`. O `CLAUDE.md` foi corrigido: quem barra é `node scripts/gates.mjs`, e não o lint.

**Commit:** `c739371`

## 2. O gate de código sem uso não via certas dependências

**O que aconteceu.** O agente (Claude Code) adotou o `knip` na G10 e a deu como pronta depois de testar só dependências comuns, como `lodash` e `axios`. O `knip` tem isenções próprias, que não aparecem na saída dele: dá como usada a dependência que outra instalada aceita como opcional. Declarar `terser`, `esbuild` ou `sass` no front, ou `jiti` na API, sem ninguém usar, passava com código 0.

A mesma revisão do incidente 1 achou o problema. A primeira correção também ficou incompleta: `sass` e `less` continuaram passando, porque o `knip` os aceita por outro motivo, o de estarem instalados. Só apareceu porque as violações foram plantadas de novo depois da correção.

**Mudança no harness.** A G10, em `scripts/gates.mjs`, desliga essas isenções antes de rodar o `knip`, inclusive a de `@types/jest` e `@types/bun`. Se uma versão nova do `knip` mudar as peças internas de que o ajuste depende, o gate falha em vez de deixar passar. O motivo e o limite que resta (`@types/node`) estão no `README.md`, em "Por que o knip (G10)".

**Commit:** `c739371`
