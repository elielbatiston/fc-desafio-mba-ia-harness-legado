# Balcão

Central de chamados. Clientes abrem chamados, uma IA faz a triagem (categoria e prioridade) em segundo plano, atendentes assumem, respondem e resolvem, e o admin acompanha as estatísticas.

- `api/`: API em Express + Prisma e o worker de triagem.
- `web/`: front em React + Vite.
- `blackbox/`: testes caixa-preta da API.

## Pré-requisitos

- Node.js 22 ou superior
- Docker com `docker compose`

## Como subir

Siga os passos na ordem. Cada parte roda em um terminal separado.

**1.** Na raiz do projeto, suba o banco (Postgres 16 na porta 5432, banco `balcao`, usuário e senha `balcao`):

```bash
docker compose up -d
```

**2.** Instale as dependências da API e crie o `.env`:

```bash
cd api && npm install && cp .env.example .env
```

Ainda em `api/`, gere o segredo que assina os tokens de login. Sem ele a API e o worker não sobem:

```bash
node -e "console.log('JWT_SECRET=' + require('crypto').randomBytes(32).toString('hex'))" >> .env
```

Se o seu `.env` é antigo e tem `JWT_SECRET=dev-secret`, apague essa linha antes de rodar o comando. Quem estava logado precisa entrar de novo.

**3.** Ainda dentro de `api/`, rode as migrations e a seed:

```bash
npx prisma migrate deploy && npm run seed
```

**4.** Ainda dentro de `api/`, suba a API (porta 4000):

```bash
npm run dev
```

**5.** Em outro terminal, a partir da raiz, suba o worker de triagem:

```bash
cd api && npm run worker
```

**6.** Em outro terminal, a partir da raiz, suba o front (porta 5173):

```bash
cd web && npm install && npm run dev
```

Abra http://localhost:5173.

## Contas da seed

| Papel | E-mail | Senha |
|---|---|---|
| admin | `admin@balcao.dev` | `Admin@123` |
| atendente | `agente@balcao.dev` | `Agente@123` |
| cliente | `cliente@balcao.dev` | `Cliente@123` |

## IA

Por padrão a API usa o modo fake (`AI_MODE=fake` no `.env`), que classifica os chamados por palavras-chave e não precisa de chave nenhuma. Para usar a OpenAI, coloque `AI_MODE=openai` e preencha `OPENAI_API_KEY`.

## Tipos e lint

Dentro de `api/` ou de `web/`:

```bash
npm run check
npm run fix
```

- `check` roda o TypeScript e o ESLint sem alterar nada. Qualquer erro ou warning faz o comando falhar.
- `fix` aplica as correções automáticas do ESLint, lista o que sobrou e, com o lint limpo, confere os tipos. Erro de tipo, `any` e variável sem uso não têm correção automática: o comando aponta o arquivo e a linha, e a correção é manual.

### Gates

Na raiz do projeto, com as dependências de `api/` e de `web/` instaladas:

```bash
node scripts/gates.mjs
```

Roda todas as verificações, sem parar na primeira falha, e termina com uma linha por regra e arquivo violado (ex.: `G1 api/src/main.ts`). Sai com código 1 se houver violação. Regras cobertas até agora:

- G1: tipos, em `api/` e em `web/`. Comentário que esconde erro de tipo (`@ts-expect-error`, mesmo com descrição, `@ts-ignore` e `@ts-nocheck`) também conta como violação.
- G2: lint, em `api/` e em `web/`.
- G3: testes unitários da API (`api/src/**/*.test.ts`). Teste desligado com `skip`, `todo` ou `only` também conta como violação.
- G4: nada em `api/src/http/` importa `@prisma/client` nem módulo de `api/src/repositories/`, inclusive imports só de tipo, `export from`, `require()`, `import()`, `/// <reference>` e `declare module`. `import()` ou `require()` com caminho calculado também conta como violação.
- G5: `process.env` só aparece em `api/src/config/`, e `import.meta.env` só em `web/src/config/`. Conta também quem chega no `env` por outro caminho: `process['env']`, `const { env } = process`, guardar ou repassar o `process`, `globalThis.process` e importar `node:process`. Ler outro membro direto, como `process.exit()`, pode.
- G6: nada em `api/src/services/` importa `express`, `multer` nem módulo de `api/src/http/`, nas mesmas formas de import da G4, nem usa os tipos globais do Express, como `Express.Multer.File` (veja [Imports só de tipo](#imports-só-de-tipo-g6-e-g8)). O serviço lança `DomainError` (`api/src/domain/errors.ts`), e `api/src/http/errors.ts` escolhe o status.
- G7: o pacote `openai`, inclusive subcaminhos como `openai/resources`, só é importado em `api/src/integrations/`, nas mesmas formas de import da G4. Vale para o código de `api/` (`src/`, `prisma/` e `test/`) e de `web/src/`. Quem precisa da IA chama as funções de `api/src/integrations/ai-client.ts`.
- G8: nada em `web/` importa arquivos de `api/`, inclusive imports só de tipo, nas mesmas formas de import da G4, mais `import.meta.glob()`. Vale também para os arquivos fora de `src/`, como `vite.config.ts`. O front descreve as respostas da API com os próprios tipos, em `web/src/api/`.
- G9: nenhum import circular em `api/src/` nem em `web/src/`, nas mesmas formas de import da G8, fora `/// <reference>` e `declare module`. Import só de tipo também conta, assim como arquivo que importa a si mesmo e ciclo que passa por fora de `src/` (ex.: `api/test/`). A saída mostra o caminho completo do ciclo. O que dois serviços compartilham vai para `api/src/domain/`.
- G10: nenhum arquivo, export (inclusive de tipo) ou dependência declarada sem uso em `api/` e em `web/`. Conta também o arquivo que só o próprio teste usa. Para dependência, a linha traz o nome dela (ex.: `G10 api/package.json lodash`). Quem verifica é o knip, e a justificativa está em [Por que o knip (G10)](#por-que-o-knip-g10).
- G11: `JWT_SECRET` é obrigatório, tem 32 caracteres ou mais e é o único segredo que assina e confere tokens. É regra própria do Balcão, fora das dez do enunciado. A motivação e o exemplo de violação estão em [Regra própria G11](#regra-própria-g11-segredo-do-jwt).
- G12: em `api/src/`, `express` e `multer` só são importados em `api/src/http/`, nas mesmas formas de import da G4. Os tipos globais do Express seguem a mesma regra. Também é regra própria do Balcão. A motivação e os exemplos de violação estão em [Regra própria G12](#regra-própria-g12-express-só-na-camada-http).

### Imports só de tipo (G6 e G8)

**O problema.** `import type` some na compilação, então uma verificação que olhasse o JavaScript gerado não veria nada. Mas a dependência existe: um serviço que recebe o `Request` do Express só serve para HTTP, e um front que usa os tipos de `api/` quebra quando a API muda por dentro.

**A decisão.**

- *Ler o código-fonte, e não o resultado da compilação.* `scripts/gates.mjs` usa o parser do TypeScript que já está instalado em cada pasta. Nele, `import type { X }`, `import { type X }`, `export type`, `import type X = require()` e `import('...').X` ainda existem, e o gate trata todos como import comum.
- *Contar também o que traz tipos sem ser import.* `/// <reference path>`, `/// <reference types>` e `declare module '...'` criam a mesma dependência. A checagem é a mesma na G4, na G6, na G7 e na G8.
- *Barrar os tipos globais do Express nos serviços.* `@types/express` e `@types/multer` declaram um namespace global, e com isso `Express.Request` e `Express.Multer.File` compilam sem import nenhum. O enunciado só fala em importar, mas o serviço ficaria preso ao Express do mesmo jeito.

**Os limites.**

- A G6 acusa qualquer uso do nome `Express` em `api/src/services/`, mesmo que seja um tipo do próprio Balcão. Se isso acontecer, escolha outro nome.
- A G6 olha o que cada serviço cita diretamente. Se um arquivo de `api/src/domain/` repassar um tipo do Express, quem é acusado é esse arquivo, pela [G12](#regra-própria-g12-express-só-na-camada-http), e não o serviço que o importa.

**Como corrigir.** No serviço, declare um tipo com só os campos que ele usa, e deixe a rota montar esse objeto. No front, descreva a resposta em `web/src/api/`.

### Por que o knip (G10)

**O problema.** O Balcão acumulou código que ninguém usava: um arquivo inteiro (`legacy-sla.ts`), duas funções mortas, exports que só o próprio arquivo usava e duas dependências instaladas sem nenhum import (`lodash` na API e `axios` no front). Nada disso quebra, e por isso ninguém percebe. Mas confunde quem lê, pessoa ou agente: havia dois cálculos de SLA diferentes, nenhum em uso, e o `CLAUDE.md` mandava usar o axios num front que só usa `fetch`.

**A decisão.** Usar o [knip](https://knip.dev), uma ferramenta feita para isso, em vez de escrever a verificação em `scripts/gates.mjs`.

- *Saber o que está sem uso é mais difícil do que parece.* Uma dependência pode não ter import nenhum e estar em uso: por um script do `package.json` (`tsx`, `prisma`), por um arquivo de configuração ou por ser o `@types/` de outra. O knip já entende esses casos. Escrever e manter isso aqui seria manter uma segunda ferramenta.
- *TypeScript e ESLint não cobrem.* Os dois acusam variável e import sem uso dentro de um arquivo, mas não o export que nenhum outro arquivo importa.
- *As outras regras continuam sem dependência.* De G4 a G9 são regras pequenas e específicas do Balcão, que cabem em poucas linhas. A G10 é um problema genérico, que já tem solução pronta.

**O custo.** Uma dependência de desenvolvimento em `api/` e outra em `web/`, com as que ela traz junto. Nenhuma é usada pela aplicação em execução. Cada passada leva cerca de meio segundo.

**O que configuramos.** O padrão do knip deixa brechas. A configuração está em `api/knip.json` e `web/knip.json`, e o resto em `scripts/gates.mjs`:

- *Entradas escritas uma a uma.* Por padrão, um arquivo com nome de entrada, como `src/index.ts`, nunca é acusado. Processo novo (outro worker, por exemplo) precisa entrar em `entry`, com `!` no fim.
- *`includeEntryExports`.* Sem ele, export morto em `main.ts` passa. Pelo mesmo motivo, os plugins do Vite e do Vitest não escolhem as entradas.
- *Uma segunda passada sem os testes.* Todo serviço tem teste, então um serviço que a API deixou de usar pareceria em uso para sempre.
- *Sem supressão.* As tags `@public`, `@beta` e `@alias`, em qualquer comentário, escondem um export do knip, e por isso o gate as acusa. O arquivo de supressões dele é ignorado.
- *Dependência opcional não ganha isenção.* O knip dá como usada qualquer dependência que outra instalada aceita como opcional. Com isso, `terser` e `esbuild` no front (o Vite aceita) e `jiti` na API (o ESLint aceita) passavam sem ninguém usar. Ele também dá como usados `sass`, `less` e `stylus` só por estarem instalados (o gate exige um arquivo `.scss`, `.less` ou `.styl`), e nunca acusa `@types/jest` nem `@types/bun`. Não há opção para mudar isso, então o gate ajusta o knip antes de rodar. O ajuste usa peças internas dele: se uma versão nova as mudar, a G10 falha e avisa, em vez de deixar passar.
- *Uma única exceção:* o `export default` do `vite.config.ts`, que quem lê é o próprio Vite.

**Os limites.**

- Export usado só por teste é aceito, desde que o arquivo esteja em uso.
- O knip não acusa um tipo que aparece na assinatura de outro export em uso, mesmo que ninguém o importe.
- `@types/node` sem uso não é acusado: o knip não distingue quem usa os tipos do Node.
- Dependência opcional que outra ferramenta carrega sozinha, sem import nem configuração que a cite, pode ser acusada mesmo em uso. Hoje não há nenhuma assim.
- Um `ignore` novo no `knip.json` esconderia violações sem o gate perceber. Mudança nesse arquivo pede revisão.

**Como corrigir.** Apague o que não tem uso. Se só o próprio arquivo usa, tire o `export`. Para dependência, rode `npm uninstall <nome>` na pasta. Para ver só esta regra, rode `npx knip` em `api/` ou em `web/`; a segunda passada é `npx knip --production --include files`. As dependências opcionais sem uso só aparecem em `node scripts/gates.mjs`.

### Regra própria G11: segredo do JWT

**O problema.** O token de login leva o id e o papel do usuário, e a API confia nele porque foi assinado com `JWT_SECRET`. Quando a variável faltava, a API usava `'dev-secret'` sem avisar. O `.env.example` trazia o mesmo valor, então quem seguia o README também ficava com ele. Como esse texto está no repositório, qualquer pessoa podia assinar um token com `role: 'admin'` e entrar como admin, sem senha.

**A decisão.**

- *Falhar na partida, e não avisar no log.* Aviso passa despercebido, e o sistema parece funcionar. API parada alguém conserta antes de publicar.
- *Em todo ambiente, e não só em produção.* Sem `NODE_ENV`, a API assume `development`. Uma exceção para desenvolvimento valeria também para o deploy que esqueceu essa variável.
- *No mínimo 32 caracteres.* São 256 bits, o tamanho recomendado para a assinatura que usamos (HS256), e o mínimo já recusa `dev-secret`. O tamanho não garante que o segredo seja aleatório: use o comando do passo 2.
- *Sem valor no `.env.example`.* Segredo versionado é segredo público.

As rotas, os corpos e os status da API não mudam. Muda só a partida com configuração insegura.

**O que o gate confere.**

1. Carrega `api/src/config/env.ts` com segredo ausente, vazio, `dev-secret` e curto, em cada `NODE_ENV`, e exige que todos sejam recusados. Como executa o arquivo, pega qualquer forma de escrever um valor padrão.
2. Em `api/src/`, `sign` e `verify` do `jsonwebtoken` só recebem `env.JWT_SECRET`, escrito direto na chamada, e `JWT_SECRET` não aparece em nenhum outro lugar.
3. `api/.env.example` não traz valor para `JWT_SECRET`.

**Como disparar o problema.** Há dois exemplos versionados em `kit-gates/violacoes/`: `G11-a-segredo-com-padrao` (o erro original) e `G11-b-token-com-segredo-fixo`. Com o `git status` limpo, na raiz, este comando planta um de cada vez, roda os gates e desfaz:

```bash
bash kit-gates/verificar.sh . "node scripts/gates.mjs" G11
```

Os dois têm de sair como `barrada`. Para ver a saída do gate com os próprios olhos, plante o erro original à mão:

```bash
cp kit-gates/violacoes/G11-a-segredo-com-padrao/arquivos/api/src/config/segredo-jwt.ts.modelo api/src/config/segredo-jwt.ts
node scripts/gates.mjs
```

Os gates falham, e a lista final traz `G11 api/src/config/segredo-jwt.ts`. Desfaça com:

```bash
rm api/src/config/segredo-jwt.ts
```

Para ver a API se recusar a subir, rode em `api/`:

```bash
JWT_SECRET= npm start
```

Ela sai com erro e a mensagem `JWT_SECRET ausente ou com menos de 32 caracteres`.

### Regra própria G12: Express só na camada HTTP

**O problema.** A G6 impede um serviço de importar o Express, mas só olha o que o próprio serviço cita. Bastava um arquivo de outra pasta repassar o tipo para o serviço voltar a depender do Express sem ninguém ver:

```ts
// api/src/domain/requisicao.ts
export type { Request } from 'express'

// api/src/services/x.ts: para a G6, é só um import do domínio
import type { Request } from '../domain/requisicao'
```

O worker também usa os serviços, o domínio e os repositórios, e nele não existe requisição HTTP. O que depende do Express não serve para ele.

**A decisão.**

- *Barrar onde o Express entra, e não seguir o caminho do tipo.* Se só `api/src/http/` pode importar o Express, nenhuma outra pasta tem o que repassar. A saída aponta o arquivo que precisa mudar, e não o serviço, que só recebeu o tipo.
- *Valer para toda a `api/src/`.* Serviços também importam de `repositories/` e de `config/`, e o repasse funcionaria por lá do mesmo jeito.
- *Manter a G6.* Ela é do enunciado e cobre também os módulos de `api/src/http/`. Um serviço que importa o Express aparece nas duas regras.

Nenhum arquivo precisou mudar: o código já respeitava a regra quando ela foi criada. Ela existe para continuar assim.

**O limite.** Qualquer uso do nome `Express` fora de `api/src/http/` é acusado, como na G6.

**Como disparar o problema.** Há dois exemplos versionados em `kit-gates/violacoes/`: `G12-a-dominio-repassa-tipo` (o caso acima) e `G12-b-repositorio-com-tipo-global`. Com o `git status` limpo, na raiz:

```bash
bash kit-gates/verificar.sh . "node scripts/gates.mjs" G12
```

Os dois têm de sair como `barrada`.

**Como corrigir.** Declare no domínio um tipo com só os campos necessários, e deixe a rota montar esse objeto a partir da requisição.

## Testes

**Unitários**, dentro de `api/` (não precisam de banco):

```bash
npm test
```

**Integração**, dentro de `api/`. Eles usam um banco separado, `balcao_test`, que precisa ser criado e migrado na mão antes da primeira vez. Com o banco do passo 1 no ar, a partir da raiz:

```bash
docker compose exec db psql -U balcao -c "CREATE DATABASE balcao_test"
cd api
DATABASE_URL=postgresql://balcao:balcao@localhost:5432/balcao_test npx prisma migrate deploy
npm run test:integration
```

**Caixa-preta**, com a API e o worker no ar (passos 4 e 5), a partir da raiz:

```bash
cd blackbox && npm install && npm test
```

## Registro de incidentes

Os erros que os agentes cometeram neste repositório, e o que mudou no harness para que não se repitam, estão em [docs/incidentes.md](docs/incidentes.md).

## Problemas comuns

- **A API ou o worker não sobe e cita `JWT_SECRET`**: falta o segredo no `api/.env`, ou ele é curto. Gere um com o comando do passo 2.
- **Porta 4000 ocupada**: tem outra API rodando. Descubra o processo com `lsof -i :4000` e mate com `kill -9 <pid>`.
- **Porta 5173 ocupada**: o Vite não troca de porta sozinho. Mate o processo que está nela, do mesmo jeito.
- **Porta 5432 ocupada**: provavelmente tem um Postgres instalado na máquina. Pare ele (`sudo service postgresql stop`) antes do passo 1.
- **A seed falha com "Unique constraint failed"**: a seed já rodou nesse banco. Para começar do zero, rode `docker compose down -v` e volte ao passo 1.
- **Chamado fica "Em triagem" para sempre**: o worker não está rodando. Veja o passo 5.
- **Erro de CORS no navegador**: abra o front em `http://localhost:5173`, e não em `127.0.0.1`.
- **Os anexos sumiram**: eles ficam em `/tmp/balcao/uploads`, que é apagado quando a máquina reinicia.
