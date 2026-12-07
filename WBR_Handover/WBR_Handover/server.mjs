// Cloud Run HTTP wrapper — builds the WBR and emails it on GET /.
// GCP credentials passed as GCP_CREDENTIALS_B64 (base64 JSON) -> written to sa_key.json.
import http from 'http'
import { writeFileSync, readdirSync, mkdirSync, renameSync } from 'fs'
import { spawnSync } from 'child_process'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'

const ROOT = dirname(fileURLToPath(import.meta.url))

// Write sa_key.json from env var so _q.mjs can find it via SA_KEY_PATH
const credsB64 = process.env.GCP_CREDENTIALS_B64
if (!credsB64) { console.error('GCP_CREDENTIALS_B64 not set'); process.exit(1) }
const SA_KEY_PATH = join(ROOT, 'sa_key.json')
writeFileSync(SA_KEY_PATH, Buffer.from(credsB64, 'base64'))
process.env.SA_KEY_PATH = SA_KEY_PATH

process.env.REPORT_MAIL_FROM = process.env.REPORT_MAIL_FROM || 'reports@myfrido.com'

function istNow() {
  return new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 19).replace('T', ' ')
}

function newestFile(dir, pattern) {
  try {
    const files = readdirSync(join(ROOT, dir)).filter(f => pattern.test(f))
    return files.length ? join(ROOT, dir, files.sort().at(-1)) : null
  } catch { return null }
}

function run(cmd, args, env = {}) {
  const result = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', env: { ...process.env, ...env } })
  if (result.status !== 0) throw new Error(`${cmd} ${args[0]} exited with code ${result.status}`)
}

async function runWbr() {
  const cutoff = istNow()
  const stamp = cutoff.slice(0, 10)
  console.log(`Cut-off: ${cutoff}`)

  // 1. Build — produces WBR_*.xlsx in ROOT and JSON in wbr_data/
  run('node', ['scripts/wbr/build.mjs', '--fixes', '--cutoff', cutoff])

  // 2. Move xlsx into reports/
  mkdirSync(join(ROOT, 'reports'), { recursive: true })
  const built = readdirSync(ROOT).find(f => /^WBR_.*_asof_.*\.xlsx$/.test(f))
  if (!built) throw new Error('build.mjs did not produce a .xlsx file')
  const xlsxDest = join(ROOT, 'reports', built)
  renameSync(join(ROOT, built), xlsxDest)

  // 3. Email
  const jsonPath = newestFile('wbr_data', /^wbr_.*\.json$/)
  if (!jsonPath) throw new Error('No JSON found in wbr_data/')
  run('node', ['scripts/send_email.mjs', '--xlsx', xlsxDest, '--json', jsonPath])
}

const server = http.createServer(async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.writeHead(405).end('Method not allowed'); return
  }
  console.log(`${new Date().toISOString()} — trigger received, building WBR...`)
  try {
    await runWbr()
    console.log('WBR sent successfully.')
    res.writeHead(200, { 'Content-Type': 'text/plain' }).end('OK — WBR sent\n')
  } catch (err) {
    console.error('WBR run failed:', err.message)
    res.writeHead(500, { 'Content-Type': 'text/plain' }).end(`Error: ${err.message}\n`)
  }
})

server.listen(Number(process.env.PORT) || 8080, () => {
  console.log(`WBR server listening on port ${process.env.PORT || 8080}`)
})
