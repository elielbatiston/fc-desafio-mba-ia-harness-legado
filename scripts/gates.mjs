// Roda os gates e termina com uma linha por regra e arquivo violado: "G1 api/src/x.ts".
// Uso, da raiz do repositório: node scripts/gates.mjs
import { execFile } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PASTAS = ['api', 'web']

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

const REGRAS = [
  { id: 'G1', nome: 'tipos', verificar: tipos },
  { id: 'G2', nome: 'lint', verificar: lint },
]

const execucoes = REGRAS.flatMap((regra) => PASTAS.map((pasta) => ({ regra, pasta })))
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
