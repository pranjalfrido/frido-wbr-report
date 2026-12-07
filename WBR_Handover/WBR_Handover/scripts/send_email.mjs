// Emails the WBR workbook via Microsoft Graph (same auth pattern as the other MIS email reports).
// Usage: node scripts/send_email.mjs [--xlsx path] [--json path] [--dry-run]
//   Without --xlsx / --json it picks the newest WBR_*.xlsx in reports/ and wbr_data/.
//   --dry-run writes the HTML preview to reports/email_preview.html and exits without sending.
//
// Settings from .env: OTP_FRIDO_CLIENT_ID, OTP_FRIDO_TENANT_ID, OTP_FRIDO_CLIENT_SECRET,
//   REPORT_MAIL_FROM (defaults to reports@myfrido.com), MAIL_TO, MAIL_CC, MAIL_ALERT_TO.
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'fs'
import { join, basename, dirname } from 'path'
import { fileURLToPath } from 'url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

// Load .env
try {
  for (const line of readFileSync(join(ROOT, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim()
  }
} catch { /* no .env is fine if env vars are already set */ }

const args = process.argv.slice(2)
const arg = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null }
const DRY_RUN = args.includes('--dry-run')
const addrs = (k) => (process.env[k] || '').split(',').map(s => s.trim()).filter(Boolean)

// Rows shown in the email body headline table
const HEADLINE = ['OP01', 'OP03S', 'CN02', 'LG12', 'LG02', 'LG05L', 'LG06', 'RE02', 'EX02', 'RE05.1',
                  'CS01', 'CS02', 'CS05.c0', 'CS11']

function newest(dir, glob) {
  try {
    return readdirSync(join(ROOT, dir))
      .filter(f => f.match(glob))
      .map(f => ({ f, t: 0 + new Date(0).setTime(0) || require('fs').statSync(join(ROOT, dir, f)).mtimeMs }))
  } catch { return [] }
}

function newestFile(dir, pattern) {
  try {
    const files = readdirSync(join(ROOT, dir)).filter(f => pattern.test(f))
    if (!files.length) return null
    return join(ROOT, dir, files.sort().at(-1))
  } catch { return null }
}

function fmt(v, kind) {
  if (v == null) return '–'
  if (kind === 'pct') return (v * 100).toFixed(1) + '%'
  if (kind === 'count') return Math.round(v).toLocaleString('en-IN')
  if (kind === 'ratio1') return v.toFixed(1)
  return v.toFixed(2)
}

function buildHtml(data) {
  const w1hdr = data.periods.w1.header.replace('\n', ' ')
  return `<p>Hi Syed,</p>
<p>Please find attached the Weekly Business Review Report for ${w1hdr}.</p>
<p>Thanks &amp; regards,<br>Suraj Singh</p>`
}

async function graphToken() {
  const { OTP_FRIDO_CLIENT_ID: cid, OTP_FRIDO_TENANT_ID: tid, OTP_FRIDO_CLIENT_SECRET: sec } = process.env
  if (!cid || !tid || !sec) throw new Error('Missing OTP_FRIDO_* credentials in .env')
  const res = await fetch(`https://login.microsoftonline.com/${tid}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: cid, client_secret: sec, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }),
  })
  const json = await res.json()
  if (!res.ok) throw new Error(`Token error: ${json.error} – ${json.error_description}`)
  return json.access_token
}

async function sendViaGraph(token, sender, { to, cc, subject, html, fileName, fileBuffer }) {
  const call = async (method, path, body) => {
    const res = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(sender)}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (!res.ok) throw new Error(`Graph ${method} ${path} (${res.status}): ${await res.text()}`)
    return res.status === 202 || res.status === 204 ? null : res.json()
  }
  const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  const message = {
    subject,
    body: { contentType: 'HTML', content: `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#222">${html}</div>` },
    toRecipients: to.map(a => ({ emailAddress: { address: a } })),
    ccRecipients: cc.map(a => ({ emailAddress: { address: a } })),
    attachments: [{
      '@odata.type': '#microsoft.graph.fileAttachment',
      name: fileName,
      contentType: XLSX_MIME,
      contentBytes: fileBuffer.toString('base64'),
    }],
  }
  await call('POST', '/sendMail', { message, saveToSentItems: true })
  console.log(`Sent "${subject}" from ${sender} to ${[...to, ...cc].join(', ')} (${(fileBuffer.length / 1048576).toFixed(1)} MB attachment)`)
}

// ---- Main ----
const xlsxPath = arg('--xlsx') || newestFile('reports', /^WBR_.*\.xlsx$/)
const jsonPath = arg('--json') || newestFile('wbr_data', /^wbr_.*\.json$/)

if (!xlsxPath || !jsonPath) {
  console.error('No report found – run scripts/wbr/build.mjs first')
  process.exit(1)
}

const data = JSON.parse(readFileSync(jsonPath, 'utf8'))
const failed = (data.checks || []).filter(c => c.at(-1) !== '✓')

if (failed.length) {
  console.error(`${failed.length} consistency check(s) failed – report not sent`)
  failed.forEach(c => console.error(' FAIL', c.join(' | ')))
  const alertTo = addrs('MAIL_ALERT_TO')
  if (alertTo.length && !DRY_RUN) {
    const token = await graphToken()
    const sender = process.env.REPORT_MAIL_FROM || 'reports@myfrido.com'
    await sendViaGraph(token, sender, {
      to: alertTo, cc: [],
      subject: 'WBR NOT sent – consistency checks failed',
      html: `<p>${failed.length} consistency check(s) failed:</p><pre>${failed.map(c => c.join(' | ')).slice(0, 50).join('\n')}</pre>`,
      fileName: 'checks_failed.txt',
      fileBuffer: Buffer.from(failed.map(c => c.join(' | ')).join('\n')),
    })
  }
  process.exit(2)
}

const html = buildHtml(data)

if (DRY_RUN) {
  mkdirSync(join(ROOT, 'reports'), { recursive: true })
  const preview = join(ROOT, 'reports', 'email_preview.html')
  writeFileSync(preview, html)
  const w1 = data.periods.w1.header.replace('\n', ' ')
  console.log(`Dry run: subject = "Weekly Business Review – ${w1}" | attachment = ${basename(xlsxPath)} | preview = ${preview}`)
  process.exit(0)
}

const to = addrs('MAIL_TO')
if (!to.length) { console.error('MAIL_TO not set in .env'); process.exit(1) }

const sender = process.env.REPORT_MAIL_FROM || 'reports@myfrido.com'
const w1 = data.periods.w1.header.replace('\n', ' ')
const token = await graphToken()
await sendViaGraph(token, sender, {
  to,
  cc: addrs('MAIL_CC'),
  subject: `Weekly Business Review – ${w1}`,
  html,
  fileName: basename(xlsxPath),
  fileBuffer: readFileSync(xlsxPath),
})
