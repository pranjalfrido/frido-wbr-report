"""Writes the WBR workbook from scripts/wbr/build.mjs output, using the teammate's
original workbook as the style template.

Usage: python scripts/wbr/write_workbook.py <template.xlsx> <data.json> <out.xlsx>

Sheet layout: row 1 title, row 3 the one column header (frozen), then each section as a
title row followed by its metric rows. Columns: A spacer, B ID, C Metric, D–H 4-wk / W-3 /
W-2 / W-1 / W0, I–J change, K–L W-1 numerator / denominator, M Note, N How it's calculated.
Scope, cut-off and the verification block follow the last section.
Rows, labels, units and the calculation text come from data['layout']; the template only
supplies styles. Every value, note, change formula and check is generated.
"""
import json
import sys
from copy import copy

import openpyxl

TEMPLATE, DATA, OUT = sys.argv[1:4]
PERIODS = ['wk4', 'w3', 'w2', 'w1', 'w0']
DASH = '—'
LAKH = '[>=10000000]##\\,##\\,##\\,##0;[>=100000]##\\,##\\,##0;##,##0'
FMT = {
    'count': LAKH, 'pct': '0.0%', 'ratio2': '0.00', 'ratio1': '0.0',
    'hrs': '0.0" hrs"', 'days': '0.0" d"', 'min': '0.0" min"', 'sec': '0" sec"',
}
REL = '\\+0.0%;\\-0.0%;0.0%'
PP = '\\+0.0" pp";\\-0.0" pp";0.0" pp"'
HEADERS = ['', 'ID', 'Metric', None, None, None, None, None, 'Change W-1\nvs W-2', 'Change W-1\nvs 4-wk',
           'W-1\nnumerator', 'W-1\ndenominator', 'Note', "How it's\ncalculated"]
WIDTHS = {'A': 3, 'B': 7, 'C': 52, 'D': 14, 'E': 14, 'F': 14, 'G': 14, 'H': 15, 'I': 12, 'J': 12,
          'K': 12, 'L': 13, 'M': 60, 'N': 110}
VAL = {'wk4': 'D', 'w3': 'E', 'w2': 'F', 'w1': 'G', 'w0': 'H'}
# Output column -> template column whose style it takes (template: A ID, B Metric, C 4-wk, D W-2,
# E W-1 highlighted, F W0 italic, G–H change, I–J num/den, K note).
STYLE_FROM = {1: 1, 2: 1, 3: 2, 4: 3, 5: 4, 6: 4, 7: 5, 8: 6, 9: 7, 10: 8, 11: 9, 12: 10, 13: 11, 14: 11}

data = json.load(open(DATA, encoding='utf-8'))
vals = data['values']
src = openpyxl.load_workbook(TEMPLATE).active

# Template style rows (template columns: A ID, B Metric, C–F periods, G–H change, I–J num/den, K note)
ROW_TITLE, ROW_SUB, ROW_SECTION, ROW_HEADER, ROW_METRIC, ROW_CHILD = 1, 2, 6, 7, 8, 9
ROW_VER = next(r for r in range(1, src.max_row + 1)
               if str(src.cell(r, 1).value or '').startswith('Verification'))

wb = openpyxl.Workbook()
ws = wb.active
ws.title = 'WBR'
for col, w in WIDTHS.items():
    ws.column_dimensions[col].width = w


def copy_style(dst, s):
    if s.has_style:
        dst.font = copy(s.font)
        dst.fill = copy(s.fill)
        dst.border = copy(s.border)
        dst.alignment = copy(s.alignment)
        dst.number_format = s.number_format
        dst.protection = copy(s.protection)


def style_row(src_r, dst_r):
    for dst_c, src_c in STYLE_FROM.items():
        copy_style(ws.cell(dst_r, dst_c), src.cell(src_r, src_c))
    h = src.row_dimensions[src_r].height
    if h:
        ws.row_dimensions[dst_r].height = h


def pct(x):
    return f'{round(x * 100)}%'


def note_for(v):
    notes = []
    w1 = v.get('w1') or {}
    ms = w1.get('matureShare')
    if w1.get('value') is None and ms is not None:
        notes.append('W-1 not final yet – shown once the window closes')
    elif ms is not None and ms < 0.995:
        notes.append(f'W-1 not final yet – only {pct(ms)} of the week is old enough to judge')
    for p in PERIODS:
        for n in ((v.get(p) or {}).get('note') or '').split('; '):
            # Maturity is already stated above from matureShare.
            if n and not n.lower().startswith('not final yet') and n not in notes:
                notes.append(n)
    return '; '.join(notes) or None


# ---- Title and the one header row ----
style_row(ROW_TITLE, 1)
ws.cell(1, 1).value = data['title']
style_row(ROW_HEADER, 3)
for c, h in enumerate(HEADERS, start=1):
    ws.cell(3, c).value = h
for p, col in VAL.items():
    ws[f'{col}3'].value = data['periods'][p]['header']
ws.freeze_panes = 'D4'

# ---- Sections ----
r = 3
for i, section in enumerate(data['layout']):
    if i:
        r += 1
    r += 1
    style_row(ROW_SECTION, r)
    ws.cell(r, 1).value = section['title']

    for row in section['rows']:
        r += 1
        style_row(ROW_METRIC if row.get('id') else ROW_CHILD, r)
        ws.cell(r, 2).value = row.get('id')
        ws.cell(r, 3).value = row['label'] if row.get('id') else '    ' + row['label']
        v = vals.get(row['key']) or {}
        fmt = row['fmt']
        for p, col in VAL.items():
            x = (v.get(p) or {}).get('value')
            cell = ws[f'{col}{r}']
            cell.value = DASH if x is None else x
            cell.number_format = FMT[fmt]
        # Change W-1 (G) vs W-2 (F) and vs 4-wk (D)
        if fmt == 'pct':
            ws.cell(r, 9).value = f'=IFERROR((G{r}-F{r})*100,"—")'
            ws.cell(r, 10).value = f'=IFERROR((G{r}-D{r})*100,"—")'
            ws.cell(r, 9).number_format = ws.cell(r, 10).number_format = PP
        else:
            ws.cell(r, 9).value = f'=IFERROR(G{r}/F{r}-1,"—")'
            ws.cell(r, 10).value = f'=IFERROR(G{r}/D{r}-1,"—")'
            ws.cell(r, 9).number_format = ws.cell(r, 10).number_format = REL
        w1 = v.get('w1') or {}
        if fmt in ('pct', 'ratio1', 'ratio2') and w1.get('value') is not None and w1.get('den'):
            for c, x in ((11, w1.get('num')), (12, w1.get('den'))):
                ws.cell(r, c).value = x
                ws.cell(r, c).number_format = LAKH if float(x).is_integer() else '#,##0.0'
        ws.cell(r, 13).value = note_for(v)
        ws.cell(r, 14).value = row.get('logic')

# ---- Scope, generation note and verification ----
r += 2
for text in (data['subtitle'], data['verificationLine']):
    r += 1
    style_row(ROW_SUB, r)
    ws.cell(r, 1).value = text
r += 2
style_row(ROW_VER, r)
ws.cell(r, 1).value = data['verificationTitle']
# Check fields [metric, period, check, value, recomputed, match] -> columns B, D, C, E, F, G,
# so the long check text sits in the wide Metric column.
VER_COLS = [2, 4, 3, 5, 6, 7]
r += 1
style_row(ROW_VER + 1, r)
for c, h in zip(VER_COLS, data['verificationColumns']):
    ws.cell(r, c).value = h
for chk in data['checks']:
    r += 1
    style_row(ROW_VER + 2, r)
    for c, x in zip(VER_COLS, chk):
        cell = ws.cell(r, c)
        cell.value = x
        if isinstance(x, str) and x.startswith('='):
            cell.data_type = 's'  # text, not a formula
    for c in (5, 6):
        ws.cell(r, c).number_format = '0.0000' if isinstance(chk[3], float) and chk[3] <= 1 else '#,##0.##'

wb.save(OUT)
print('Saved', OUT, 'rows', r)
