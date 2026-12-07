// Shared BigQuery runner for the WBR section modules (scripts/wbr/<section>.mjs).
// Reads sa_key.json in place (SA_KEY_PATH, else the repo root); never copy or print it.
import { BigQuery } from '@google-cloud/bigquery'
import { fileURLToPath } from 'url'
import { join, dirname } from 'path'

const KEY = process.env.SA_KEY_PATH || join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'sa_key.json')
const bq = new BigQuery({ keyFilename: KEY, projectId: 'frido-429506' })

export async function q(sql, params) {
  const [rows] = await bq.query({ query: sql, params, maximumBytesBilled: '30000000000' })
  return rows
}

// Percentile on a pre-sorted array, same rule as scripts/_wbr_compute_week.mjs.
export function percentile(sorted, p) {
  if (!sorted.length) return null
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]
}

export function average(arr) {
  return arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : null
}
