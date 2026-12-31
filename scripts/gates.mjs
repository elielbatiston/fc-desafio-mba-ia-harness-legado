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

function importsDoArquivo(ts, arquivo, texto, opcoes) {
  const fonte = ts.createSourceFile(arquivo, texto, ts.ScriptTarget.Latest, true)
  const imports = []
  const visitar = (no) => {
    const modulo = moduloImportado(ts, no)
    if (modulo) {
      const linha = fonte.getLineAndCharacterOfPosition(modulo.getStart()).line + 1
      const citado = ts.isStringLiteralLike(modulo) ? modulo.text : null
      imports.push({ linha, texto: citado ?? modulo.getText(), destino: citado && destinoDoImport(ts, arquivo, citado, opcoes) })
    }
    ts.forEachChild(no, visitar)
  }
  visitar(fonte)
  return imports
}

// Arquivo do projeto vira caminho relativo à raiz (inclusive por alias do tsconfig); pacote fica com o nome.
function destinoDoImport(ts, arquivo, texto, opcoes) {
  const { resolvedModule } = ts.resolveModuleName(texto, arquivo, opcoes, ts.sys)
  if (resolvedModule && !resolvedModule.isExternalLibraryImport) return relativo('.', resolvedModule.resolvedFileName)
  return /^(\.{0,2}\/|\.{1,2}$)/.test(texto) ? relativo('.', path.resolve(path.dirname(arquivo), texto)) : texto
}

// Nada em `<pasta>/<origem>` importa um destino que case com `proibido`.
function fronteira(origem, proibido) {
  return async (pasta) => {
    try {
      const ts = createRequire(path.join(RAIZ, pasta, 'package.json'))('typescript')
      const base = path.join(RAIZ, pasta)
      const { config } = ts.readConfigFile(path.join(base, 'tsconfig.json'), ts.sys.readFile)
      const { options } = ts.parseJsonConfigFileContent(config, ts.sys, base)
      const nomes = await readdir(path.join(base, origem), { recursive: true })
      const violacoes = []
      for (const nome of nomes.filter((n) => /\.[cm]?[jt]sx?$/.test(n))) {
        const arquivo = path.join(base, origem, nome)
        for (const { linha, texto, destino } of importsDoArquivo(ts, arquivo, await readFile(arquivo, 'utf8'), options)) {
          if (destino === null) {
            violacoes.push({ arquivo: relativo('.', arquivo), linha, mensagem: `import com caminho calculado, não dá para verificar: ${texto}` })
          } else if (proibido.test(destino)) {
            violacoes.push({ arquivo: relativo('.', arquivo), linha, mensagem: `${pasta}/${origem}/ não pode importar ${destino}` })
          }
        }
      }
      return { falhou: false, violacoes, saida: '' }
    } catch (erro) {
      // Falta o npm install ou a pasta mudou de lugar: o main trata como falha da ferramenta.
      return { falhou: true, violacoes: [], saida: String(erro) }
    }
  }
}

// O Prisma pelo nome ou por caminho até o node_modules (.prisma/client é o client gerado), e os repositórios.
const BANCO = /(^|node_modules\/)[@.]prisma\/client(\/|$)|^api\/src\/repositories(\/|\.|$)/

const REGRAS = [
  { id: 'G1', nome: 'tipos', pastas: ['api', 'web'], verificar: tipos },
  { id: 'G2', nome: 'lint', pastas: ['api', 'web'], verificar: lint },
  { id: 'G3', nome: 'testes unitários', pastas: ['api'], verificar: testes },
  { id: 'G4', nome: 'camada HTTP sem acesso ao banco', pastas: ['api'], verificar: fronteira('src/http', BANCO) },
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
