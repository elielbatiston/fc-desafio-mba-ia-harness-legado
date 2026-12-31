// Roda os gates e termina com uma linha por regra e arquivo violado: "G1 api/src/x.ts".
// Dependência sem uso traz também o nome: "G10 api/package.json lodash".
// Uso, da raiz do repositório: node scripts/gates.mjs
import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseEnv, stripVTControlCharacters } from 'node:util'

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function node(pasta, args, env = process.env) {
  const cwd = path.join(RAIZ, pasta)
  return new Promise((resolve) => {
    execFile(process.execPath, args, { cwd, env, maxBuffer: Infinity }, (erro, stdout, stderr) =>
      resolve({ falhou: erro !== null, stdout, stderr }),
    )
  })
}

function rodar(pasta, script, args) {
  return node(pasta, [path.join('node_modules', script), ...args])
}

// Caminho relativo à raiz: um erro visto pelo web/ pode estar num arquivo de api/.
function relativo(pasta, arquivo) {
  return path.relative(RAIZ, path.resolve(RAIZ, pasta, arquivo)).split(path.sep).join('/')
}

async function tipos(pasta) {
  const { falhou, stdout, stderr } = await rodar(pasta, 'typescript/bin/tsc', ['--noEmit', '--pretty', 'false'])
  const violacoes = []
  for (const linha of stdout.split(/\r?\n/)) {
    const comArquivo = linha.match(/^(.+?)\((\d+),\d+\): error (TS\d+: .*)$/)
    const semArquivo = linha.match(/^error (TS\d+: .*)$/)
    if (comArquivo) {
      violacoes.push({ arquivo: relativo(pasta, comArquivo[1]), linha: comArquivo[2], mensagem: comArquivo[3] })
    } else if (semArquivo) {
      violacoes.push({ arquivo: `${pasta}/tsconfig.json`, linha: 1, mensagem: semArquivo[1] })
    }
  }
  return { falhou, violacoes, saida: stdout + stderr }
}

async function lint(pasta) {
  const { falhou, stdout, stderr } = await rodar(pasta, 'eslint/bin/eslint.js', ['.', '--max-warnings=0', '--format', 'json'])
  let resultados = []
  try {
    resultados = JSON.parse(stdout)
  } catch {
    // Sem JSON o ESLint nem chegou a rodar: o main trata como falha da ferramenta.
    return { falhou: true, violacoes: [], saida: stdout + stderr }
  }
  const violacoes = resultados.flatMap((r) =>
    r.messages.map((m) => ({
      arquivo: relativo(pasta, r.filePath),
      linha: m.line ?? 1,
      mensagem: `${m.message} (${m.ruleId ?? 'eslint'})`,
    })),
  )
  return { falhou, violacoes, saida: stderr }
}

function resumir(texto) {
  return stripVTControlCharacters(texto).replace(/\s+/g, ' ').trim().slice(0, 200)
}

function problemasDoArquivo({ status, message, assertionResults }) {
  const problemas = []
  for (const teste of assertionResults) {
    const linha = teste.location?.line ?? 1
    if (teste.status === 'failed') {
      const [motivo] = (teste.failureMessages[0] ?? 'falhou').split('\n')
      problemas.push({ linha, mensagem: `${teste.fullName}: ${resumir(motivo)}` })
    } else if (teste.status !== 'passed' && status === 'passed') {
      // skip e todo: o Vitest aprova, mas a regra exige que os testes rodem.
      problemas.push({ linha, mensagem: `${teste.fullName}: o teste não roda (${teste.status})` })
    }
  }
  // Import quebrado, erro de sintaxe ou hook que falha: o arquivo falha sem nenhum teste falhar.
  if (status === 'failed' && problemas.length === 0) {
    problemas.push({ linha: 1, mensagem: resumir(message) || 'falhou fora dos testes; rode npm test para ver o erro' })
  }
  return problemas
}

async function testes(pasta) {
  const temporaria = await mkdtemp(path.join(os.tmpdir(), 'gates-'))
  try {
    const relatorio = path.join(temporaria, 'vitest.json')
    const { falhou, stdout, stderr } = await rodar(pasta, 'vitest/vitest.mjs', [
      'run',
      '--reporter=dot',
      '--reporter=json',
      `--outputFile.json=${relatorio}`,
      '--includeTaskLocation',
      '--allowOnly=false',
    ])
    const saida = stripVTControlCharacters(stdout + stderr)
    let arquivos
    try {
      arquivos = JSON.parse(await readFile(relatorio, 'utf8')).testResults
    } catch {
      // Sem relatório o Vitest nem chegou a rodar: o main trata como falha da ferramenta.
      return { falhou: true, violacoes: [], saida }
    }
    const violacoes = arquivos.flatMap((a) =>
      problemasDoArquivo(a).map((problema) => ({ arquivo: relativo(pasta, a.name), ...problema })),
    )
    // Erro fora de um teste (ex.: promise rejeitada sem await) só aparece no texto, não no JSON.
    for (const [, arquivo] of saida.matchAll(/This error originated in "(.+?)" test file/g)) {
      violacoes.push({ arquivo: relativo(pasta, arquivo), linha: 1, mensagem: 'erro não tratado durante os testes; rode npm test para ver' })
    }
    return { falhou, violacoes, saida }
  } finally {
    await rm(temporaria, { recursive: true, force: true })
  }
}

// O módulo citado por um nó, em qualquer forma de import: estático, só de tipo, export from,
// import(), require(), import.meta.glob() (do Vite) e import('...') em posição de tipo. Undefined se o nó não importa nada.
function moduloImportado(ts, no) {
  if (ts.isImportDeclaration(no) || ts.isExportDeclaration(no)) return no.moduleSpecifier
  if (ts.isExternalModuleReference(no)) return no.expression
  if (ts.isImportTypeNode(no)) return ts.isLiteralTypeNode(no.argument) ? no.argument.literal : no.argument
  if (ts.isCallExpression(no)) {
    const dinamico = no.expression.kind === ts.SyntaxKind.ImportKeyword
    if (dinamico || /^((module\.)?require(\.resolve)?|import\.meta\.glob)$/.test(no.expression.getText())) return no.arguments[0]
  }
  return undefined
}

function todosOsNos(ts, fonte) {
  const nos = []
  const visitar = (no) => {
    nos.push(no)
    ts.forEachChild(no, visitar)
  }
  visitar(fonte)
  return nos
}

function linhaDe(no) {
  return no.getSourceFile().getLineAndCharacterOfPosition(no.getStart()).line + 1
}

// Arquivo do projeto vira caminho relativo à raiz (inclusive por alias do tsconfig); pacote fica com o nome.
function destinoDoImport(ts, arquivo, texto, opcoes) {
  const { resolvedModule } = ts.resolveModuleName(texto, arquivo, opcoes, ts.sys)
  if (resolvedModule && !resolvedModule.isExternalLibraryImport) return relativo('.', resolvedModule.resolvedFileName)
  return /^(\.{0,2}\/|\.{1,2}$)/.test(texto) ? relativo('.', path.resolve(path.dirname(arquivo), texto)) : texto
}

// Lê cada arquivo de código de `<pasta>/<origem>` com o TypeScript da própria pasta e junta o que `inspecionar` acusar.
// Dependências e build (node_modules/ e dist/, fora do Git) não são código do projeto.
function varrer(origem, inspecionar) {
  return async (pasta) => {
    try {
      const ts = createRequire(path.join(RAIZ, pasta, 'package.json'))('typescript')
      const base = path.join(RAIZ, pasta)
      const { config } = ts.readConfigFile(path.join(base, 'tsconfig.json'), ts.sys.readFile)
      const { options } = ts.parseJsonConfigFileContent(config, ts.sys, base)
      const nomes = await readdir(path.join(base, origem), { recursive: true })
      const violacoes = []
      for (const nome of nomes.filter((n) => /\.[cm]?[jt]sx?$/.test(n))) {
        const caminho = path.join(base, origem, nome)
        if (/^(node_modules|dist)[\\/]/.test(path.relative(base, caminho))) continue
        const fonte = ts.createSourceFile(caminho, await readFile(caminho, 'utf8'), ts.ScriptTarget.Latest, true)
        const arquivo = relativo('.', caminho)
        const nos = todosOsNos(ts, fonte)
        violacoes.push(...inspecionar({ ts, pasta, caminho, arquivo, nos, options }).map((v) => ({ arquivo, ...v })))
      }
      return { falhou: false, violacoes, saida: '' }
    } catch (erro) {
      // Falta o npm install ou a pasta mudou de lugar: o main trata como falha da ferramenta.
      return { falhou: true, violacoes: [], saida: String(erro) }
    }
  }
}

function caminhoCalculado(modulo) {
  return { linha: linhaDe(modulo), mensagem: `import com caminho calculado, não dá para verificar: ${modulo.getText()}` }
}

// Nada em `<pasta>/<origem>` importa um destino que case com `proibido`, fora a pasta `exceto`, se houver.
function fronteira(origem, proibido, exceto) {
  return varrer(origem, ({ ts, pasta, caminho, arquivo, nos, options }) => {
    if (exceto && arquivo.startsWith(exceto)) return []
    const mensagem = (destino) =>
      exceto ? `só ${exceto} pode importar ${destino}` : `${path.posix.join(pasta, origem)}/ não pode importar ${destino}`
    // `/// <reference path="..." />` e `/// <reference types="..." />` trazem tipos para a compilação sem nenhum nó de import.
    const [fonte] = nos
    const citados = [
      ...fonte.referencedFiles.map((r) => ({ ...r, destino: relativo('.', path.resolve(path.dirname(caminho), r.fileName)) })),
      ...fonte.typeReferenceDirectives.map((r) => ({ ...r, destino: destinoDoImport(ts, caminho, r.fileName, options) })),
    ]
    const referencias = citados.flatMap(({ destino, pos }) => {
      if (!proibido.test(destino)) return []
      return [{ linha: fonte.getLineAndCharacterOfPosition(pos).line + 1, mensagem: mensagem(destino) }]
    })
    const imports = nos.flatMap((no) => {
      // `declare module 'express'` não importa nada, mas estende os tipos do módulo.
      const estendido = ts.isModuleDeclaration(no) && ts.isStringLiteral(no.name) ? no.name : undefined
      const modulo = estendido ?? moduloImportado(ts, no)
      if (!modulo) return []
      if (!ts.isStringLiteralLike(modulo)) return [caminhoCalculado(modulo)]
      const destino = destinoDoImport(ts, caminho, modulo.text, options)
      if (!proibido.test(destino)) return []
      return [{ linha: linhaDe(modulo), mensagem: mensagem(destino) }]
    })
    return [...referencias, ...imports]
  })
}

// Os pacotes de tipos do Express e do multer declaram o namespace global `Express`: `Express.Multer.File` compila sem import.
function semTipoGlobalDoExpress(origem, exceto) {
  return varrer(origem, ({ ts, pasta, arquivo, nos }) => {
    if (exceto && arquivo.startsWith(exceto)) return []
    const mensagem = exceto ? `só ${exceto} pode usar os tipos globais do Express` : `${pasta}/${origem}/ não pode usar os tipos globais do Express`
    return nos.filter((no) => ts.isIdentifier(no) && no.text === 'Express').map((no) => ({ linha: linhaDe(no), mensagem }))
  })
}

// O menor caminho de imports que sai de `inicio` e volta a ele. Undefined se não há ciclo.
function menorCiclo(imports, inicio) {
  const anterior = new Map()
  const fila = [inicio]
  for (const atual of fila) {
    for (const destino of imports.get(atual)?.keys() ?? []) {
      if (destino === inicio) {
        const volta = [inicio]
        for (let passo = atual; passo !== inicio; passo = anterior.get(passo)) volta.unshift(passo)
        return [inicio, ...volta]
      }
      if (anterior.has(destino)) continue
      anterior.set(destino, atual)
      fila.push(destino)
    }
  }
  return undefined
}

// Nenhum arquivo de `<pasta>/src/` importa a si mesmo, nem passando por outros. Import só de tipo também conta.
// Lê a pasta inteira porque o ciclo pode sair de src/ e voltar, por exemplo por test/.
async function ciclos(pasta) {
  const origem = `${pasta}/src/`
  const imports = new Map()
  const { falhou, violacoes, saida } = await varrer('.', ({ ts, caminho, arquivo, nos, options }) => {
    const linhas = new Map()
    const calculados = []
    for (const no of nos) {
      const modulo = moduloImportado(ts, no)
      if (!modulo) continue
      if (!ts.isStringLiteralLike(modulo)) {
        calculados.push(caminhoCalculado(modulo))
        continue
      }
      // Só import.meta.glob aceita curinga, e o Vite tira do resultado o próprio arquivo que chama.
      const destinos = modulo.text.includes('*')
        ? ts.sys.readDirectory(path.dirname(caminho), undefined, undefined, [modulo.text]).map((d) => relativo('.', d)).filter((d) => d !== arquivo)
        : [destinoDoImport(ts, caminho, modulo.text, options)]
      for (const destino of destinos) if (!linhas.has(destino)) linhas.set(destino, linhaDe(modulo))
    }
    imports.set(arquivo, linhas)
    return arquivo.startsWith(origem) ? calculados : []
  })(pasta)
  for (const [arquivo, linhas] of imports) {
    const ciclo = arquivo.startsWith(origem) && menorCiclo(imports, arquivo)
    if (ciclo) violacoes.push({ arquivo, linha: linhas.get(ciclo[1]), mensagem: `import circular: ${ciclo.join(' → ')}` })
  }
  return { falhou, violacoes, saida }
}

// O que a G10 cobra do knip. Ele também acusa outras coisas, como dependência não declarada, que não são desta regra.
const SEM_USO = {
  files: 'arquivo',
  dependencies: 'dependência',
  devDependencies: 'dependência de desenvolvimento',
  exports: 'export',
  types: 'export de tipo',
  enumMembers: 'membro de enum exportado',
  namespaceMembers: 'membro de namespace exportado',
}

// O knip dá como usada a dependência que outra instalada aceita como opcional (o Vite aceita sass, terser, esbuild...),
// dá como usado o compilador de estilo (sass, less, stylus) só por estar instalado e nunca acusa @types/jest nem @types/bun.
// Ele não tem opção para isso, então o ajuste entra antes de ele rodar.
// Usa peças internas do knip: se uma versão nova mudar alguma, ele sai sem JSON, e o gate falha em vez de deixar passar.
const KNIP_SEM_ISENCAO = `
  import { readdirSync } from 'node:fs'
  import { extname } from 'node:path'
  const { DependencyDeputy } = await import(new URL('DependencyDeputy.js', process.env.KNIP_DIST))
  const { IGNORE_DEFINITELY_TYPED } = await import(new URL('constants.js', process.env.KNIP_DIST))
  const { builtInCompilers } = await import(new URL('compilers/index.js', process.env.KNIP_DIST))
  for (const nome of ['jest', 'bun']) IGNORE_DEFINITELY_TYPED.delete(nome)

  const itens = readdirSync('.', { withFileTypes: true }).filter((i) => !['node_modules', 'dist'].includes(i.name))
  const nomes = itens.flatMap((i) => (i.isDirectory() ? readdirSync(i.name, { recursive: true }) : [i.name]))
  const extensoes = new Set(nomes.map((nome) => extname(nome)))
  for (const compilador of builtInCompilers) {
    if (!Array.isArray(compilador.dependencies)) throw new Error('o knip mudou por dentro: builtInCompilers')
    if (!compilador.extensions.some((e) => extensoes.has(e))) compilador.dependencies = []
  }

  const original = DependencyDeputy.prototype.setHostDependencies
  let aplicado = false
  DependencyDeputy.prototype.setHostDependencies = function (pasta, quemPede) {
    for (const [nome, pacotes] of quemPede) {
      if (pacotes.some((p) => typeof p.isPeerOptional !== 'boolean')) throw new Error('o knip mudou por dentro: isPeerOptional')
      quemPede.set(nome, pacotes.filter((p) => !p.isPeerOptional))
    }
    aplicado = true
    return original.call(this, pasta, quemPede)
  }
  process.on('exit', () => {
    if (!aplicado) console.log('o knip mudou por dentro: setHostDependencies não foi chamado')
  })
`

async function knip(pasta, tipos, ...args) {
  const opcoes = ['--no-progress', '--no-suppressions', '--reporter', 'json', '--include', tipos]
  // Só a passada que cobra dependência precisa do ajuste.
  const ajuste = tipos.includes('dependencies') ? ['--import', `data:text/javascript,${encodeURIComponent(KNIP_SEM_ISENCAO)}`] : []
  const env = { ...process.env, KNIP_DIST: pathToFileURL(path.join(RAIZ, pasta, 'node_modules/knip/dist/')).href }
  const { falhou, stdout, stderr } = await node(pasta, [...ajuste, 'node_modules/knip/bin/knip.js', ...opcoes, ...args], env)
  let problemas
  try {
    problemas = JSON.parse(stdout).issues
  } catch {
    // Sem JSON o knip nem chegou a rodar: o main trata como falha da ferramenta.
    return { falhou: true, violacoes: [], saida: stdout + stderr }
  }
  const violacoes = problemas.flatMap((problema) =>
    Object.entries(SEM_USO).flatMap(([tipo, nome]) =>
      (problema[tipo] ?? []).map((item) => ({
        arquivo: relativo(pasta, problema.file),
        linha: item.line ?? 1,
        mensagem: tipo === 'files' ? 'arquivo sem uso' : `${nome} sem uso: ${item.name}`,
        // A linha final da dependência traz o nome dela: o arquivo é sempre o package.json.
        alvo: /dependencies$/i.test(tipo) ? item.name : undefined,
      })),
    ),
  )
  return { falhou, violacoes, saida: stderr }
}

// Nada sem uso na pasta. A configuração está em `<pasta>/knip.json`; o porquê de cada escolha, no README.
async function semUso(pasta) {
  const [tudo, producao] = await Promise.all([
    knip(pasta, 'files,dependencies,exports,types,enumMembers,namespaceMembers'),
    knip(pasta, 'files', '--production'),
  ])
  // Sem os testes como entrada, aparece também o arquivo que só o próprio teste usa.
  const jaAcusados = new Set(tudo.violacoes.map((v) => v.arquivo))
  const soPorTeste = producao.violacoes
    .filter((v) => !jaAcusados.has(v.arquivo))
    .map((v) => ({ ...v, mensagem: 'arquivo usado só por teste' }))
  return {
    falhou: tudo.falhou || producao.falhou,
    // Se uma das passadas não rodou, a outra não pode esconder a falha.
    violacoes: [tudo, producao].some((r) => r.falhou && r.violacoes.length === 0) ? [] : [...tudo.violacoes, ...soPorTeste],
    saida: tudo.saida + producao.saida,
  }
}

// Nenhum comentário, de qualquer tipo, traz uma das marcas de `padrao`: são comentário de supressão, que não vale.
function semComentario(padrao, motivo) {
  return varrer('.', ({ nos: [fonte] }) =>
    [...fonte.text.matchAll(/\/\*[\s\S]*?\*\/|\/\/.*/g)].flatMap((comentario) =>
      [...comentario[0].matchAll(padrao)].map((marca) => ({
        linha: fonte.getLineAndCharacterOfPosition(comentario.index + marca.index).line + 1,
        mensagem: `${marca[0]} ${motivo}`,
      })),
    ),
  )
}

// O lint aceita @ts-expect-error com descrição, e o TypeScript não mostra o erro que qualquer uma delas cobre.
const semSupressaoDeTipo = semComentario(/@ts-(expect-error|ignore|nocheck)\b/g, 'esconde erro de tipo')

const semTagQueEsconde = semComentario(/@(public|beta|alias)\b/g, 'esconde do knip um export sem uso')

// Leitura de membro: `x.nome`, `x?.nome`, `x['nome']` ou `typeof x.nome` em posição de tipo.
// O nome é null quando é calculado (`x[chave]`). Undefined se o nó não lê membro nenhum.
function membroLido(ts, no) {
  if (ts.isPropertyAccessExpression(no)) return { objeto: no.expression, nome: no.name.text }
  if (ts.isQualifiedName(no)) return { objeto: no.left, nome: no.right.text }
  if (ts.isElementAccessExpression(no)) {
    const chave = no.argumentExpression
    return { objeto: no.expression, nome: ts.isStringLiteralLike(chave) ? chave.text : null }
  }
  return undefined
}

// Parênteses, `as`, `satisfies` e `!` não mudam o valor: `(process as X).env` ainda é process.env.
function semEnvelope(ts, no) {
  const envelopes = [
    ts.isParenthesizedExpression,
    ts.isAsExpression,
    ts.isSatisfiesExpression,
    ts.isTypeAssertionExpression,
    ts.isNonNullExpression,
  ]
  let atual = no
  while (envelopes.some((eh) => eh(atual))) atual = atual.expression
  return atual
}

// O `process` global: solto, tirado de um objeto (`const { process } = globalThis`) ou lido de globalThis.
function ehProcess(ts, no) {
  const lido = membroLido(ts, no)
  if (lido) return lido.nome === 'process' && /^(globalThis|global)$/.test(semEnvelope(ts, lido.objeto).getText())
  return ts.isIdentifier(no) && no.text === 'process' && usaValor(ts, no)
}

// O identificador lê o valor, em vez de só dar nome a alguma coisa.
function usaValor(ts, no) {
  const pai = no.parent
  if (ts.isShorthandPropertyAssignment(pai)) return true
  if (ts.isBindingElement(pai) && pai.initializer !== no) return (pai.propertyName ?? pai.name) === no
  // Aqui é só um nome: declaração, chave de objeto ou membro de outro objeto (`servico.process`).
  return pai.name !== no && pai.propertyName !== no && !(ts.isQualifiedName(pai) && pai.right === no)
}

function ehImportMeta(ts, no) {
  return ts.isMetaProperty(no) && no.keywordToken === ts.SyntaxKind.ImportKeyword
}

// O `env` de `objeto` só é lido em `<pasta>/src/config/`. Fora dali, só passa a leitura direta de outro membro
// (`process.exit()`): guardar, desestruturar ou repassar o objeto levaria o env junto, sem dar para verificar.
function ambiente({ objeto, ehObjeto, modulo }) {
  return varrer('src', ({ ts, pasta, arquivo, nos }) => {
    if (arquivo.startsWith(`${pasta}/src/config/`)) return []
    const mensagem = `${objeto}.env só pode ser lido em ${pasta}/src/config/`
    const permitidos = new Set()
    for (const no of nos) {
      const lido = membroLido(ts, no)
      if (lido && lido.nome !== null && lido.nome !== 'env') permitidos.add(semEnvelope(ts, lido.objeto))
      // `typeof process` só pergunta se existe, e `process(...)` só pode ser uma função local.
      if (ts.isTypeOfExpression(no) || ts.isCallExpression(no)) permitidos.add(semEnvelope(ts, no.expression))
    }
    return nos.flatMap((no) => {
      const importado = moduloImportado(ts, no)
      const importaObjeto = importado && ts.isStringLiteralLike(importado) && modulo?.test(importado.text)
      if (!importaObjeto && (!ehObjeto(ts, no) || permitidos.has(no))) return []
      return [{ linha: linhaDe(no), mensagem }]
    })
  })
}

// Roda dentro de api/ e carrega a configuração de verdade, uma vez para cada segredo e NODE_ENV.
const SONDA_DO_SEGREDO = `
  const alvo = require.resolve('./src/config/env.ts')
  const carregar = (segredo, nodeEnv) => {
    for (const [nome, valor] of [['JWT_SECRET', segredo], ['NODE_ENV', nodeEnv]]) {
      if (valor === undefined) delete process.env[nome]
      else process.env[nome] = valor
    }
    for (const chave of Object.keys(require.cache)) if (!chave.includes('node_modules')) delete require.cache[chave]
    try {
      return { valor: require(alvo).env.JWT_SECRET }
    } catch (erro) {
      return { erro: String(erro) }
    }
  }
  const fracos = { ausente: undefined, vazio: '', '"dev-secret"': 'dev-secret', 'com 31 caracteres': 'x'.repeat(31) }
  const aceitos = []
  const ambientes = [undefined, 'development', 'test', 'production']
  for (const [nome, segredo] of Object.entries(fracos)) {
    const onde = ambientes.filter((nodeEnv) => !carregar(segredo, nodeEnv).erro?.includes('JWT_SECRET'))
    if (onde.length === ambientes.length) aceitos.push(nome)
    else if (onde.length > 0) aceitos.push(nome + ' (NODE_ENV ' + onde.map((n) => n ?? 'ausente').join(', ') + ')')
  }
  const forte = require('node:crypto').randomBytes(32).toString('hex')
  const { valor, erro } = carregar(forte, undefined)
  console.log('\\n' + JSON.stringify({ aceitos, erro, trocado: !erro && valor !== forte }))
`

// api/src/config/env.ts recusa segredo ausente ou fraco. Carregar o módulo pega qualquer forma de escrever o padrão.
async function segredoObrigatorio(pasta) {
  try {
    const arquivo = `${pasta}/src/config/env.ts`
    // As outras variáveis vêm do exemplo, e não da máquina: o resultado não depende de quem roda.
    const { JWT_SECRET: _, ...exemplo } = parseEnv(await readFile(path.join(RAIZ, pasta, '.env.example'), 'utf8'))
    const { stdout, stderr } = await node(pasta, ['--require', 'tsx/cjs', '--eval', SONDA_DO_SEGREDO], exemplo)
    const { aceitos, erro, trocado } = JSON.parse(stdout.trim().split('\n').at(-1) || 'null') ?? { erro: stderr }
    // Com um segredo bom a configuração tem de carregar; se não carrega, as recusas acima não provam nada.
    if (erro) return { falhou: true, violacoes: [], saida: `${arquivo} não carrega com um JWT_SECRET válido: ${erro}` }
    const linhas = (await readFile(path.join(RAIZ, arquivo), 'utf8')).split('\n')
    const linha = linhas.findIndex((l) => l.includes('JWT_SECRET')) + 1 || 1
    const mensagens = []
    if (aceitos.length > 0) mensagens.push(`a API sobe com JWT_SECRET ${aceitos.join(', ')}`)
    if (trocado) mensagens.push('env.JWT_SECRET não é o valor que veio do ambiente')
    return { falhou: false, violacoes: mensagens.map((mensagem) => ({ arquivo, linha, mensagem })), saida: '' }
  } catch (erro) {
    return { falhou: true, violacoes: [], saida: String(erro) }
  }
}

// O exemplo é copiado para virar o .env: segredo escrito ali é público.
async function exemploSemSegredo(pasta) {
  const arquivo = `${pasta}/.env.example`
  try {
    const texto = await readFile(path.join(RAIZ, arquivo), 'utf8')
    if (!parseEnv(texto).JWT_SECRET) return { falhou: false, violacoes: [], saida: '' }
    const linha = texto.split('\n').findIndex((l) => /^\s*(export\s+)?JWT_SECRET\s*=/.test(l)) + 1 || 1
    return { falhou: false, violacoes: [{ arquivo, linha, mensagem: 'não pode trazer valor para JWT_SECRET' }], saida: '' }
  } catch (erro) {
    return { falhou: true, violacoes: [], saida: String(erro) }
  }
}

// Os nomes que um arquivo importa de um módulo: Map de nome local para nome importado ('*' é o módulo inteiro).
function nomesImportados(ts, nos, ehModulo) {
  const nomes = new Map()
  for (const no of nos.filter((n) => ts.isImportDeclaration(n) && n.importClause && ehModulo(n.moduleSpecifier.text))) {
    const { name, namedBindings } = no.importClause
    if (name) nomes.set(name.text, '*')
    if (namedBindings && ts.isNamespaceImport(namedBindings)) nomes.set(namedBindings.name.text, '*')
    if (namedBindings && ts.isNamedImports(namedBindings)) {
      for (const { name: local, propertyName } of namedBindings.elements) {
        const importado = (propertyName ?? local).text
        nomes.set(local.text, importado === 'default' ? '*' : importado)
      }
    }
  }
  return nomes
}

// Todo token é assinado e conferido com o env.JWT_SECRET de config/env.ts, escrito direto na chamada.
// Fora dali, nem JWT_SECRET nem o jsonwebtoken podem ser guardados ou repassados: dali em diante não dá para verificar.
const tokensComSegredoDoAmbiente = varrer('src', ({ ts, pasta, caminho, arquivo, nos, options }) => {
  const config = `${pasta}/src/config/env.ts`
  const violacoes = []
  const acusar = (no, mensagem) => violacoes.push({ linha: linhaDe(no), mensagem })

  const envs = nomesImportados(ts, nos, (modulo) => destinoDoImport(ts, caminho, modulo, options) === config)
  const jwts = nomesImportados(ts, nos, (modulo) => modulo === 'jsonwebtoken')
  const chamadas = new Map(nos.filter(ts.isCallExpression).map((no) => [semEnvelope(ts, no.expression), no]))
  const segredosDiretos = new Set()

  const conferirChamada = (funcao) => {
    const segredo = chamadas.get(funcao)?.arguments[1]
    const lido = segredo && membroLido(ts, segredo)
    if (lido?.nome === 'JWT_SECRET' && envs.get(lido.objeto.getText()) === 'env') {
      segredosDiretos.add(segredo.name ?? segredo.argumentExpression)
    } else {
      acusar(funcao, `${funcao.getText()} tem de ser chamado direto, com env.JWT_SECRET de ${config} como segredo`)
    }
  }

  for (const no of nos) {
    const modulo = moduloImportado(ts, no)
    if (modulo && ts.isStringLiteralLike(modulo) && /(^|node_modules\/)jsonwebtoken(\/|$)/.test(modulo.text)) {
      const direto = ts.isImportDeclaration(no) && modulo.text === 'jsonwebtoken'
      if (!direto && !ts.isImportTypeNode(no)) acusar(no, "jsonwebtoken só entra por import estático de 'jsonwebtoken'")
    }
    if (!ts.isIdentifier(no) || !jwts.has(no.text)) continue
    const exportado = ts.isExportSpecifier(no.parent) && !no.parent.parent.parent.moduleSpecifier
    if (!exportado && !usaValor(ts, no)) continue
    const importado = jwts.get(no.text)
    const lido = membroLido(ts, no.parent)
    if (importado === '*' && lido?.objeto === no && lido.nome !== null && lido.nome !== 'default') {
      if (/^(sign|verify)$/.test(lido.nome)) conferirChamada(no.parent)
    } else if (importado === '*') {
      acusar(no, 'o jsonwebtoken não pode ser guardado nem repassado')
    } else if (/^(sign|verify)$/.test(importado)) {
      conferirChamada(no)
    }
  }

  if (arquivo !== config) {
    for (const no of nos) {
      const cita = (ts.isIdentifier(no) || ts.isStringLiteralLike(no)) && no.text === 'JWT_SECRET'
      if (cita && !segredosDiretos.has(no)) {
        acusar(no, `JWT_SECRET só é definido em ${config} e só é usado direto em sign e verify`)
      }
    }
  }
  return violacoes
})

// O Prisma pelo nome ou por caminho até o node_modules (.prisma/client é o client gerado), e os repositórios.
const BANCO = /(^|node_modules\/)[@.]prisma\/client(\/|$)|^api\/src\/repositories(\/|\.|$)/

// Express e multer, inclusive pelos pacotes de tipos, e a camada HTTP da API.
const HTTP = /(^|node_modules\/)(@types\/)?(express|express-serve-static-core|multer)(\/|$)|^api\/src\/http(\/|\.|$)/

// Só os pacotes: a única pasta que pode importá-los é a da camada HTTP (G12).
const EXPRESS = /(^|node_modules\/)(@types\/)?(express|express-serve-static-core|multer)(\/|$)/
const CAMADA_HTTP = 'api/src/http/'

// O pacote da OpenAI, inclusive subcaminhos (openai/resources). A única pasta que pode importá-lo é a das integrações.
const OPENAI = /(^|node_modules\/)openai(\/|$)/
const INTEGRACOES = 'api/src/integrations/'

// Os arquivos de api/, por caminho ou pelo nome do pacote, caso ele vire dependência `file:../api`.
const API = /^(api|balcao-api)(\/|$)/

const PROCESS = { objeto: 'process', ehObjeto: ehProcess, modulo: /^(node:)?process$/ }
const IMPORT_META = { objeto: 'import.meta', ehObjeto: ehImportMeta }

const REGRAS = [
  { id: 'G1', nome: 'tipos', pastas: ['api', 'web'], verificar: tipos },
  { id: 'G1', nome: 'sem comentário que esconde erro de tipo', pastas: ['api', 'web'], verificar: semSupressaoDeTipo },
  { id: 'G2', nome: 'lint', pastas: ['api', 'web'], verificar: lint },
  { id: 'G3', nome: 'testes unitários', pastas: ['api'], verificar: testes },
  { id: 'G4', nome: 'camada HTTP sem acesso ao banco', pastas: ['api'], verificar: fronteira('src/http', BANCO) },
  { id: 'G5', nome: 'process.env só em config/', pastas: ['api'], verificar: ambiente(PROCESS) },
  { id: 'G5', nome: 'import.meta.env só em config/', pastas: ['web'], verificar: ambiente(IMPORT_META) },
  { id: 'G6', nome: 'serviços sem camada HTTP', pastas: ['api'], verificar: fronteira('src/services', HTTP) },
  { id: 'G6', nome: 'serviços sem tipo global do Express', pastas: ['api'], verificar: semTipoGlobalDoExpress('src/services') },
  { id: 'G7', nome: 'openai só em integrations/', pastas: ['api', 'web'], verificar: fronteira('src', OPENAI, INTEGRACOES) },
  { id: 'G7', nome: 'seed sem openai', pastas: ['api'], verificar: fronteira('prisma', OPENAI) },
  { id: 'G7', nome: 'testes de integração sem openai', pastas: ['api'], verificar: fronteira('test', OPENAI) },
  { id: 'G8', nome: 'front sem arquivos da API', pastas: ['web'], verificar: fronteira('.', API) },
  { id: 'G9', nome: 'sem import circular', pastas: ['api', 'web'], verificar: ciclos },
  { id: 'G10', nome: 'nada sem uso', pastas: ['api', 'web'], verificar: semUso },
  { id: 'G10', nome: 'sem tag que esconde export', pastas: ['api', 'web'], verificar: semTagQueEsconde },
  // G11 é regra própria do Balcão; a motivação está no README.
  { id: 'G11', nome: 'JWT_SECRET obrigatório e forte', pastas: ['api'], verificar: segredoObrigatorio },
  { id: 'G11', nome: 'tokens só com env.JWT_SECRET', pastas: ['api'], verificar: tokensComSegredoDoAmbiente },
  { id: 'G11', nome: '.env.example sem segredo', pastas: ['api'], verificar: exemploSemSegredo },
  // G12 também é regra própria; a motivação está no README.
  { id: 'G12', nome: 'express e multer só em http/', pastas: ['api'], verificar: fronteira('src', EXPRESS, CAMADA_HTTP) },
  { id: 'G12', nome: 'tipo global do Express só em http/', pastas: ['api'], verificar: semTipoGlobalDoExpress('src', CAMADA_HTTP) },
]

const execucoes = REGRAS.flatMap((regra) => regra.pastas.map((pasta) => ({ regra, pasta })))
const resultados = await Promise.all(
  execucoes.map(async ({ regra, pasta }) => ({ regra, pasta, ...(await regra.verificar(pasta)) })),
)

const resumo = new Set()
for (const { regra, pasta, falhou, violacoes, saida } of resultados) {
  const passou = !falhou && violacoes.length === 0
  console.log(`${passou ? 'ok    ' : 'FALHOU'} ${regra.id} ${regra.nome} em ${pasta}/`)
  for (const v of violacoes) {
    console.log(`         ${v.arquivo}:${v.linha} ${v.mensagem}`)
    resumo.add([regra.id, v.arquivo, v.alvo].filter(Boolean).join(' '))
  }
  // A ferramenta falhou sem apontar arquivo (ex.: falta o npm install): nunca conta como aprovado.
  if (falhou && violacoes.length === 0) {
    console.log(saida.trim())
    resumo.add(`${regra.id} ${pasta}/ (a ferramenta não rodou; veja a saída acima)`)
  }
}

if (resumo.size > 0) {
  console.log(`\nViolações (${resumo.size}):`)
  for (const linha of [...resumo].sort()) console.log(linha)
  process.exitCode = 1
} else {
  console.log('\nGates passaram.')
}
