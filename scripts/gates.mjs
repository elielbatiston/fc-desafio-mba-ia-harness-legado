// Roda os gates e termina com uma linha por regra e arquivo violado: "G1 api/src/x.ts".
// Uso, da raiz do repositório: node scripts/gates.mjs
import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function rodar(pasta, script, args) {
  const cwd = path.join(RAIZ, pasta)
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [path.join('node_modules', script), ...args],
      { cwd, maxBuffer: Infinity },
      (erro, stdout, stderr) => resolve({ falhou: erro !== null, stdout, stderr }),
    )
  })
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
// import(), require() e import('...') em posição de tipo. Undefined se o nó não importa nada.
function moduloImportado(ts, no) {
  if (ts.isImportDeclaration(no) || ts.isExportDeclaration(no)) return no.moduleSpecifier
  if (ts.isExternalModuleReference(no)) return no.expression
  if (ts.isImportTypeNode(no)) return ts.isLiteralTypeNode(no.argument) ? no.argument.literal : no.argument
  if (ts.isCallExpression(no)) {
    const dinamico = no.expression.kind === ts.SyntaxKind.ImportKeyword
    if (dinamico || /^(module\.)?require(\.resolve)?$/.test(no.expression.getText())) return no.arguments[0]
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

// Nada em `<pasta>/<origem>` importa um destino que case com `proibido`.
function fronteira(origem, proibido) {
  return varrer(origem, ({ ts, pasta, caminho, nos, options }) =>
    nos.flatMap((no) => {
      const modulo = moduloImportado(ts, no)
      if (!modulo) return []
      const linha = linhaDe(modulo)
      if (!ts.isStringLiteralLike(modulo)) {
        return [{ linha, mensagem: `import com caminho calculado, não dá para verificar: ${modulo.getText()}` }]
      }
      const destino = destinoDoImport(ts, caminho, modulo.text, options)
      return proibido.test(destino) ? [{ linha, mensagem: `${pasta}/${origem}/ não pode importar ${destino}` }] : []
    }),
  )
}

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
  if (!ts.isIdentifier(no) || no.text !== 'process') return false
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

// O Prisma pelo nome ou por caminho até o node_modules (.prisma/client é o client gerado), e os repositórios.
const BANCO = /(^|node_modules\/)[@.]prisma\/client(\/|$)|^api\/src\/repositories(\/|\.|$)/

const PROCESS = { objeto: 'process', ehObjeto: ehProcess, modulo: /^(node:)?process$/ }
const IMPORT_META = { objeto: 'import.meta', ehObjeto: ehImportMeta }

const REGRAS = [
  { id: 'G1', nome: 'tipos', pastas: ['api', 'web'], verificar: tipos },
  { id: 'G2', nome: 'lint', pastas: ['api', 'web'], verificar: lint },
  { id: 'G3', nome: 'testes unitários', pastas: ['api'], verificar: testes },
  { id: 'G4', nome: 'camada HTTP sem acesso ao banco', pastas: ['api'], verificar: fronteira('src/http', BANCO) },
  { id: 'G5', nome: 'process.env só em config/', pastas: ['api'], verificar: ambiente(PROCESS) },
  { id: 'G5', nome: 'import.meta.env só em config/', pastas: ['web'], verificar: ambiente(IMPORT_META) },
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
    resumo.add(`${regra.id} ${v.arquivo}`)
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
