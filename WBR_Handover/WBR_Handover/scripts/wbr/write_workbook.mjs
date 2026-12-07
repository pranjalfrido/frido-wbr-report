/**
 * Writes the WBR workbook from build.mjs output, using the teammate's
 * original workbook as the style template.
 *
 * Usage: node scripts/wbr/write_workbook.mjs <template.xlsx> <data.json> <out.xlsx>
 */
import ExcelJS from 'exceljs'
import { readFileSync } from 'fs'

const [,, TEMPLATE, DATA, OUT] = process.argv
const data = JSON.parse(readFileSync(DATA, 'utf-8'))
const vals = data.values

const PERIODS = ['wk4', 'w3', 'w2', 'w1', 'w0']
const DASH = '—'
const LAKH = '[>=10000000]##\\,##\\,##\\,##0;[>=100000]##\\,##\\,##0;##,##0'
const FMT = {
  count: LAKH, pct: '0.0%', ratio2: '0.00', ratio1: '0.0',
  hrs: '0.0" hrs"', days: '0.0" d"', min: '0.0" min"', sec: '0" sec"',
}
const REL = '\\+0.0%;\\-0.0%;0.0%'
const PP = '\\+0.0" pp";\\-0.0" pp";0.0" pp"'
const HEADERS = ['', 'ID', 'Metric', null, null, null, null, null,
  'Change W-1\nvs W-2', 'Change W-1\nvs 4-wk',
  'W-1\nnumerator', 'W-1\ndenominator', 'Note', "How it's\ncalculated"]
const WIDTHS = [3, 7, 52, 14, 14, 14, 14, 15, 12, 12, 12, 13, 60, 110]
const VAL = { wk4: 4, w3: 5, w2: 6, w1: 7, w0: 8 }

// Output col -> template col whose style it takes (1-indexed)
// Template: col1 ID, col2 Metric, col3 4-wk, col4 W-2, col5 W-1 highlighted,
//           col6 W0 italic, col7-8 change, col9-10 num/den, col11 note
const STYLE_FROM = { 1: 1, 2: 1, 3: 2, 4: 3, 5: 4, 6: 4, 7: 5, 8: 6, 9: 7, 10: 8, 11: 9, 12: 10, 13: 11, 14: 11 }

// Template style rows
const ROW_TITLE = 1, ROW_SUB = 2, ROW_SECTION = 6, ROW_HEADER = 7, ROW_METRIC = 8, ROW_CHILD = 9

function copyStyle(dst, src) {
  if (!src) return
  if (src.font) dst.font = { ...src.font }
  if (src.fill) dst.fill = { ...src.fill }
  if (src.border) dst.border = { ...src.border }
  if (src.alignment) dst.alignment = { ...src.alignment }
  if (src.numFmt) dst.numFmt = src.numFmt
}

async function main() {
  // Load template
  const tmpl = new ExcelJS.Workbook()
  await tmpl.xlsx.readFile(TEMPLATE)
  const src = tmpl.worksheets[0]

  // Find ROW_VER: first row whose col1 starts with 'Verification'
  let ROW_VER = null
  src.eachRow((row, rn) => {
    if (ROW_VER === null && String(row.getCell(1).value || '').startsWith('Verification')) {
      ROW_VER = rn
    }
  })

  // Build a cache of styles from template rows we need
  function getTemplateRowStyle(rowNum) {
    const row = src.getRow(rowNum)
    const styles = {}
    for (const [dstCol, srcCol] of Object.entries(STYLE_FROM)) {
      const cell = row.getCell(srcCol)
      styles[Number(dstCol)] = {
        font: cell.font ? { ...cell.font } : undefined,
        fill: cell.fill ? { ...cell.fill } : undefined,
        border: cell.border ? { ...cell.border } : undefined,
        alignment: cell.alignment ? { ...cell.alignment } : undefined,
        numFmt: cell.numFmt || undefined,
      }
    }
    const height = row.height
    return { styles, height }
  }

  const tmplStyles = {
    [ROW_TITLE]: getTemplateRowStyle(ROW_TITLE),
    [ROW_SUB]: getTemplateRowStyle(ROW_SUB),
    [ROW_SECTION]: getTemplateRowStyle(ROW_SECTION),
    [ROW_HEADER]: getTemplateRowStyle(ROW_HEADER),
    [ROW_METRIC]: getTemplateRowStyle(ROW_METRIC),
    [ROW_CHILD]: getTemplateRowStyle(ROW_CHILD),
  }
  if (ROW_VER) {
    tmplStyles[ROW_VER] = getTemplateRowStyle(ROW_VER)
    if (src.getRow(ROW_VER + 1)) tmplStyles[ROW_VER + 1] = getTemplateRowStyle(ROW_VER + 1)
    if (src.getRow(ROW_VER + 2)) tmplStyles[ROW_VER + 2] = getTemplateRowStyle(ROW_VER + 2)
  }

  // Create output workbook
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('WBR')

  // Set column widths
  WIDTHS.forEach((w, i) => { ws.getColumn(i + 1).width = w })

  function styleRow(tmplRow, dstRow) {
    const ts = tmplStyles[tmplRow]
    if (!ts) return
    const row = ws.getRow(dstRow)
    for (const [dstCol, style] of Object.entries(ts.styles)) {
      copyStyle(row.getCell(Number(dstCol)), style)
    }
    if (ts.height) row.height = ts.height
  }

  function setCell(r, c, value) {
    ws.getRow(r).getCell(c).value = value
    return ws.getRow(r).getCell(c)
  }

  // ---- Title and header row ----
  styleRow(ROW_TITLE, 1)
  setCell(1, 1, data.title)

  styleRow(ROW_HEADER, 3)
  HEADERS.forEach((h, i) => { if (h !== null) setCell(3, i + 1, h) })
  for (const [pk, col] of Object.entries(VAL)) {
    setCell(3, col, data.periods[pk].header)
  }
  ws.views = [{ state: 'frozen', xSplit: 3, ySplit: 3 }]

  function pct(x) { return `${Math.round(x * 100)}%` }

  function noteFor(v) {
    const notes = []
    const w1 = v.w1 || {}
    const ms = w1.matureShare
    if (w1.value == null && ms != null) {
      notes.push('W-1 not final yet – shown once the window closes')
    } else if (ms != null && ms < 0.995) {
      notes.push(`W-1 not final yet – only ${pct(ms)} of the week is old enough to judge`)
    }
    for (const p of PERIODS) {
      const n = ((v[p] || {}).note || '')
      for (const part of n.split('; ')) {
        if (part && !part.toLowerCase().startsWith('not final yet') && !notes.includes(part)) {
          notes.push(part)
        }
      }
    }
    return notes.join('; ') || null
  }

  // ---- Sections ----
  let r = 3
  for (let i = 0; i < data.layout.length; i++) {
    const section = data.layout[i]
    if (i > 0) r++
    r++
    styleRow(ROW_SECTION, r)
    setCell(r, 1, section.title)

    for (const row of section.rows) {
      r++
      styleRow(row.id ? ROW_METRIC : ROW_CHILD, r)
      if (row.id) setCell(r, 2, row.id)
      setCell(r, 3, row.id ? row.label : '    ' + row.label)

      const v = vals[row.key] || {}
      const fmt = row.fmt
      for (const [pk, col] of Object.entries(VAL)) {
        const x = (v[pk] || {}).value
        const cell = ws.getRow(r).getCell(col)
        cell.value = x == null ? DASH : x
        cell.numFmt = FMT[fmt]
      }

      // Change columns (I=9, J=10)
      if (fmt === 'pct') {
        const ci = ws.getRow(r).getCell(9)
        ci.value = { formula: `IFERROR((G${r}-F${r})*100,"—")` }
        ci.numFmt = PP
        const cj = ws.getRow(r).getCell(10)
        cj.value = { formula: `IFERROR((G${r}-D${r})*100,"—")` }
        cj.numFmt = PP
      } else {
        const ci = ws.getRow(r).getCell(9)
        ci.value = { formula: `IFERROR(G${r}/F${r}-1,"—")` }
        ci.numFmt = REL
        const cj = ws.getRow(r).getCell(10)
        cj.value = { formula: `IFERROR(G${r}/D${r}-1,"—")` }
        cj.numFmt = REL
      }

      // Numerator/denominator (K=11, L=12)
      const w1 = v.w1 || {}
      if (['pct', 'ratio1', 'ratio2'].includes(fmt) && w1.value != null && w1.den) {
        for (const [col, x] of [[11, w1.num], [12, w1.den]]) {
          const cell = ws.getRow(r).getCell(col)
          cell.value = x
          cell.numFmt = Number.isInteger(Number(x)) ? LAKH : '#,##0.0'
        }
      }

      // Note (M=13) and logic (N=14)
      const noteVal = noteFor(v)
      if (noteVal) setCell(r, 13, noteVal)
      if (row.logic) setCell(r, 14, row.logic)
    }
  }

  // ---- Scope, generation note and verification ----
  r += 2
  for (const text of [data.subtitle, data.verificationLine]) {
    r++
    styleRow(ROW_SUB, r)
    setCell(r, 1, text)
  }
  r += 2
  if (ROW_VER) {
    styleRow(ROW_VER, r)
    setCell(r, 1, data.verificationTitle)
    const VER_COLS = [2, 4, 3, 5, 6, 7]
    r++
    styleRow(ROW_VER + 1, r)
    for (const [i, h] of data.verificationColumns.entries()) {
      setCell(r, VER_COLS[i], h)
    }
    for (const chk of data.checks) {
      r++
      styleRow(ROW_VER + 2, r)
      for (const [i, x] of chk.entries()) {
        const col = VER_COLS[i]
        const cell = ws.getRow(r).getCell(col)
        cell.value = x
        if ([5, 6].includes(col)) {
          cell.numFmt = typeof chk[3] === 'number' && chk[3] <= 1 ? '0.0000' : '#,##0.##'
        }
      }
    }
  }

  await wb.xlsx.writeFile(OUT)
  console.log('Saved', OUT, 'rows', r)
}

main().catch(e => { console.error(e); process.exit(1) })
