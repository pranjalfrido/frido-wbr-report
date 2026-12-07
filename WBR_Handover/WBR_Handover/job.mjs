// Cloud Run Job entrypoint — builds the WBR and emails it, then exits.
// GCP credentials passed as GCP_CREDENTIALS_B64 (base64 JSON) -> written to sa_key.json.
import { writeFileSync, readdirSync, mkdirSync, renameSync } from 'fs'
import { spawnSync } from 'child_process'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'

const ROOT = dirname(fileURLToPath(import.meta.url))

const credsB64 = process.env.GCP_CREDENTIALS_B64
if (!credsB64) { console.error('GCP_CREDENTIALS_B64 not set'); process.exit(1) }
const SA_KEY_PATH = join(ROOT, 'sa_key.json')
writeFileSync(SA_KEY_PATH, Buffer.from(credsB64, 'base64'))
process.env.SA_KEY_PATH = SA_KEY_PATH

function istNow() {
  return new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 19).replace('T', ' ')
}

function newestFile(dir, pattern) {
  const files = readdirSync(join(ROOT, dir)).filter(f => pattern.test(f))
  return files.length ? join(ROOT, dir, files.sort().at(-1)) : null
}

function run(cmd, args) {
  const result = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', env: process.env })
  if (result.status !== 0) { console.error(`${cmd} ${args[0]} failed`); process.exit(result.status || 1) }
}

const cutoff = istNow()
console.log(`Cut-off: ${cutoff}`)

run('node', ['scripts/wbr/build.mjs', '--fixes', '--cutoff', cutoff])

mkdirSync(join(ROOT, 'reports'), { recursive: true })
const built = readdirSync(ROOT).find(f => /^WBR_.*_asof_.*\.xlsx$/.test(f))
if (!built) { console.error('build.mjs did not produce a .xlsx file'); process.exit(1) }
const xlsxDest = join(ROOT, 'reports', built)
renameSync(join(ROOT, built), xlsxDest)

const jsonPath = newestFile('wbr_data', /^wbr_.*\.json$/)
if (!jsonPath) { console.error('No JSON found in wbr_data/'); process.exit(1) }

run('node', ['scripts/send_email.mjs', '--xlsx', xlsxDest, '--json', jsonPath])
console.log('WBR sent successfully.')
