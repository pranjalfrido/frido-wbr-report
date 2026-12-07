"""Emails the WBR workbook with a short headline table in the body.

Usage: python scripts/send_email.py [--xlsx path] [--json path] [--dry-run]
  Without --xlsx / --json it picks the newest WBR_*.xlsx in reports/ and the newest json in wbr_data/.
  --dry-run writes the email body to reports/email_preview.html and sends nothing.

Settings come from environment variables (see .env.example):
  SMTP_HOST, SMTP_PORT (587 = STARTTLS, 465 = SSL), SMTP_USER, SMTP_PASSWORD,
  MAIL_FROM, MAIL_TO (comma-separated), MAIL_CC (optional), MAIL_ALERT_TO (optional).

The report is NOT sent if any consistency check in the json failed; instead a short alert goes to
MAIL_ALERT_TO (if set) and the script exits with code 2.
"""
import argparse
import glob
import html
import json
import os
import smtplib
import ssl
import sys
from email.message import EmailMessage

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# Rows shown in the email body (row key as in the json / build.mjs LAYOUT).
HEADLINE = ['OP01', 'OP03S', 'CN02', 'LG12', 'LG02', 'LG05L', 'LG06', 'RE02', 'EX02', 'RE05.1',
            'CS01', 'CS02', 'CS05.c0', 'CS11']


def newest(pattern):
    files = glob.glob(os.path.join(ROOT, pattern))
    return max(files, key=os.path.getmtime) if files else None


def fmt(v, kind):
    if v is None:
        return '–'
    if kind == 'pct':
        return f'{v * 100:.1f}%'
    if kind == 'count':
        return f'{v:,.0f}'
    if kind in ('ratio1',):
        return f'{v:.1f}'
    return f'{v:.2f}'


def body_html(data):
    rows = {r['key']: r for sec in data['layout'] for r in sec['rows']}
    p = data['periods']
    head = ''.join(f'<th>{html.escape(p[k]["header"].replace(chr(10), " "))}</th>' for k in ('w2', 'w1'))
    trs = []
    for key in HEADLINE:
        r, v = rows.get(key), data['values'].get(key)
        if not r or not v:
            continue
        cells = ''.join(f'<td style="text-align:right">{fmt((v.get(k) or {}).get("value"), r["fmt"])}</td>' for k in ('w2', 'w1'))
        trs.append(f'<tr><td>{html.escape(r["label"])}</td>{cells}</tr>')
    return f"""<p>Hi all,</p>
<p>Please find attached the Weekly Business Review for <b>{html.escape(p['w1']['header'].replace(chr(10), ' '))}</b>.</p>
<p style="color:#555">{html.escape(data['subtitle'])}</p>
<table border="1" cellpadding="5" cellspacing="0" style="border-collapse:collapse;font-family:Arial;font-size:13px">
<tr style="background:#1F4E3D;color:#fff"><th>Metric</th>{head}</tr>
{''.join(trs)}
</table>
<p>Recent weeks are still maturing for delivery, RTO, pickup and refund rows. Every row's calculation is explained in the workbook (column M).</p>
<p>This email was sent automatically.</p>"""


def smtp_send(msg):
    host, port = os.environ['SMTP_HOST'], int(os.environ.get('SMTP_PORT', '587'))
    user, pwd = os.environ.get('SMTP_USER'), os.environ.get('SMTP_PASSWORD')
    ctx = ssl.create_default_context()
    if port == 465:
        with smtplib.SMTP_SSL(host, port, context=ctx, timeout=60) as s:
            if user:
                s.login(user, pwd)
            s.send_message(msg)
    else:
        with smtplib.SMTP(host, port, timeout=60) as s:
            s.starttls(context=ctx)
            if user:
                s.login(user, pwd)
            s.send_message(msg)


def addrs(name):
    return [a.strip() for a in os.environ.get(name, '').split(',') if a.strip()]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--xlsx')
    ap.add_argument('--json')
    ap.add_argument('--dry-run', action='store_true')
    a = ap.parse_args()
    xlsx = a.xlsx or newest('reports/WBR_*.xlsx')
    js = a.json or newest('wbr_data/wbr_*.json')
    if not xlsx or not js:
        sys.exit('No report found: run scripts/wbr/build.mjs first')
    data = json.load(open(js, encoding='utf-8'))

    failed = [c for c in data.get('checks', []) if c[-1] != '✓']
    if failed:
        print(f'{len(failed)} consistency checks failed – report not sent', file=sys.stderr)
        if addrs('MAIL_ALERT_TO') and not a.dry_run:
            m = EmailMessage()
            m['Subject'] = 'WBR NOT sent – consistency checks failed'
            m['From'], m['To'] = os.environ['MAIL_FROM'], ', '.join(addrs('MAIL_ALERT_TO'))
            m.set_content('Failed checks:\n' + '\n'.join(' | '.join(map(str, c)) for c in failed[:50]))
            smtp_send(m)
        sys.exit(2)

    week = data['periods']['w1']['header'].replace('\n', ' ').replace('W-1 ', '')
    msg = EmailMessage()
    msg['Subject'] = f'Weekly Business Review – {week}'
    msg['From'] = os.environ.get('MAIL_FROM', '')
    msg['To'] = ', '.join(addrs('MAIL_TO'))
    if addrs('MAIL_CC'):
        msg['Cc'] = ', '.join(addrs('MAIL_CC'))
    body = body_html(data)
    msg.set_content('Please find the Weekly Business Review attached.')
    msg.add_alternative(body, subtype='html')
    with open(xlsx, 'rb') as f:
        msg.add_attachment(f.read(), maintype='application',
                           subtype='vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                           filename=os.path.basename(xlsx))

    if a.dry_run:
        out = os.path.join(ROOT, 'reports', 'email_preview.html')
        os.makedirs(os.path.dirname(out), exist_ok=True)
        open(out, 'w', encoding='utf-8').write(body)
        print('Dry run: subject =', msg['Subject'], '| attachment =', os.path.basename(xlsx), '| preview =', out)
        return
    smtp_send(msg)
    print('Sent', msg['Subject'], 'to', msg['To'])


if __name__ == '__main__':
    main()
