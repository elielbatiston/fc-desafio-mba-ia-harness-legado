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

- G1: tipos, em `api/` e em `web/`.
- G2: lint, em `api/` e em `web/`.
- G3: testes unitários da API (`api/src/**/*.test.ts`). Teste desligado com `skip`, `todo` ou `only` também conta como violação.
- G4: nada em `api/src/http/` importa `@prisma/client` nem módulo de `api/src/repositories/`, inclusive imports só de tipo, `export from`, `require()` e `import()`. `import()` ou `require()` com caminho calculado também conta como violação.
- G5: `process.env` só aparece em `api/src/config/`, e `import.meta.env` só em `web/src/config/`. Conta também quem chega no `env` por outro caminho: `process['env']`, `const { env } = process`, guardar ou repassar o `process`, `globalThis.process` e importar `node:process`. Ler outro membro direto, como `process.exit()`, pode.
- G6: nada em `api/src/services/` importa `express`, `multer` nem módulo de `api/src/http/`, nas mesmas formas de import da G4. O serviço lança `DomainError` (`api/src/domain/errors.ts`), e `api/src/http/errors.ts` escolhe o status.
- G7: o pacote `openai`, inclusive subcaminhos como `openai/resources`, só é importado em `api/src/integrations/`, nas mesmas formas de import da G4. Vale para o código de `api/` (`src/`, `prisma/` e `test/`) e de `web/src/`. Quem precisa da IA chama as funções de `api/src/integrations/ai-client.ts`.
- G8: nada em `web/` importa arquivos de `api/`, inclusive imports só de tipo, nas mesmas formas de import da G4, mais `import.meta.glob()` e `/// <reference path>`. Vale também para os arquivos fora de `src/`, como `vite.config.ts`. O front descreve as respostas da API com os próprios tipos, em `web/src/api/`.
- G9: nenhum import circular em `api/src/` nem em `web/src/`, nas mesmas formas de import da G8, fora `/// <reference path>`. Import só de tipo também conta, assim como arquivo que importa a si mesmo e ciclo que passa por fora de `src/` (ex.: `api/test/`). A saída mostra o caminho completo do ciclo. O que dois serviços compartilham vai para `api/src/domain/`.
- G11: `JWT_SECRET` é obrigatório, tem 32 caracteres ou mais e é o único segredo que assina e confere tokens. É regra própria do Balcão, fora das dez do enunciado. A motivação e o exemplo de violação estão em [Regra própria G11](#regra-própria-g11-segredo-do-jwt).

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

## Problemas comuns

- **A API ou o worker não sobe e cita `JWT_SECRET`**: falta o segredo no `api/.env`, ou ele é curto. Gere um com o comando do passo 2.
- **Porta 4000 ocupada**: tem outra API rodando. Descubra o processo com `lsof -i :4000` e mate com `kill -9 <pid>`.
- **Porta 5173 ocupada**: o Vite não troca de porta sozinho. Mate o processo que está nela, do mesmo jeito.
- **Porta 5432 ocupada**: provavelmente tem um Postgres instalado na máquina. Pare ele (`sudo service postgresql stop`) antes do passo 1.
- **A seed falha com "Unique constraint failed"**: a seed já rodou nesse banco. Para começar do zero, rode `docker compose down -v` e volte ao passo 1.
- **Chamado fica "Em triagem" para sempre**: o worker não está rodando. Veja o passo 5.
- **Erro de CORS no navegador**: abra o front em `http://localhost:5173`, e não em `127.0.0.1`.
- **Os anexos sumiram**: eles ficam em `/tmp/balcao/uploads`, que é apagado quando a máquina reinicia.
