#!/usr/bin/env python3
"""Disabled-by-default, result-only Kontak to Boulio synchronization."""
from __future__ import annotations

import argparse
import fcntl
import json
import os
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

STATES = {'FL': 'Florida', 'NY': 'New York', 'GA': 'Georgia', 'NJ': 'New Jersey', 'TN': 'Tennessee', 'TX': 'Texas'}
SESSIONS = {'FL': {'midday', 'evening'}, 'NY': {'midday', 'evening'}, 'GA': {'midday', 'evening', 'night'},
            'NJ': {'midday', 'evening'}, 'TN': {'morning', 'midday', 'evening'},
            'TX': {'morning', 'midday', 'evening', 'night'}}
GAMES = {'pick3': ('Pick 3', 3), 'pick4': ('Pick 4', 4)}
MAX_PAGES = 100
MAX_BODY = 256_000


def valid_date(value):
    if not isinstance(value, str) or len(value) != 10:
        return False
    try:
        return date.fromisoformat(value).isoformat() == value
    except ValueError:
        return False


def normalize(item, start, end):
    if not isinstance(item, dict) or item.get('state') not in STATES or item.get('game') not in GAMES:
        raise ValueError('invalid result identity')
    state, game = item['state'], item['game']
    draw_date, session = item.get('draw_date'), item.get('draw_session')
    if not valid_date(draw_date) or not start <= draw_date <= end or session not in SESSIONS[state]:
        raise ValueError('invalid drawing date or session')
    if date.fromisoformat(draw_date).weekday() == 6 and (state == 'TX' or (state == 'TN' and session != 'evening')):
        raise ValueError('unscheduled Sunday drawing')
    digits, width = item.get('winning_digits'), GAMES[game][1]
    if not isinstance(digits, str) or len(digits) != width or not digits.isascii() or not digits.isdecimal():
        raise ValueError('invalid winning digits')
    source, status, verified = item.get('source_attribution'), item.get('verification_status'), item.get('verified_at')
    if not isinstance(source, str) or not source.startswith('https://') or not urllib.parse.urlsplit(source).hostname:
        raise ValueError('invalid source attribution')
    if status not in ('source_matched', 'formally_verified') or item.get('correction_version') is not None:
        raise ValueError('invalid verification metadata')
    if (status == 'source_matched' and verified is not None) or (status == 'formally_verified' and not isinstance(verified, str)):
        raise ValueError('invalid verification time')
    if verified is not None:
        from datetime import datetime
        try:
            if datetime.fromisoformat(verified.replace('Z', '+00:00')).tzinfo is None:
                raise ValueError('timezone required')
        except ValueError as exc:
            raise ValueError('invalid verification time') from exc
    return {'state': STATES[state], 'game': GAMES[game][0], 'draw': session.title(),
            'result_date': draw_date, 'numbers': list(digits), 'source': source,
            'verification_status': status, 'verified_at': verified, 'correction_version': None}


def request_json(url, headers, method='GET', body=None, prefer=None):
    payload = None if body is None else json.dumps(body).encode()
    hdr = dict(headers)
    if prefer:
        hdr['Prefer'] = prefer
    request = urllib.request.Request(url, data=payload, method=method, headers=hdr)
    with urllib.request.urlopen(request, timeout=15) as response:
        raw = response.read(MAX_BODY + 1)
    if len(raw) > MAX_BODY:
        raise ValueError('response too large')
    return json.loads(raw) if raw else None


def fetch_all(base, token, start, end, fetch=request_json):
    parsed = urllib.parse.urlsplit(base)
    if parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment or parsed.path not in ('', '/'):
        raise ValueError('Kontak URL must be an HTTPS origin')
    endpoint = base.rstrip('/') + '/api/integrations/boulio/lottery-results'
    headers = {'Authorization': f'Bearer {token}', 'Accept': 'application/json'}
    seen, rows = {}, []
    for page in range(1, MAX_PAGES + 1):
        url = endpoint + '?' + urllib.parse.urlencode({'from': start, 'to': end, 'page': page})
        response = fetch(url, headers)
        if not isinstance(response, dict) or not isinstance(response.get('results'), list):
            raise ValueError('invalid Kontak response')
        for item in response['results']:
            row = normalize(item, start, end)
            identity = (row['state'], row['game'], row['draw'], row['result_date'])
            if identity in seen:
                if seen[identity] != row:
                    raise ValueError('conflicting Kontak pages')
            else:
                seen[identity] = row
                rows.append(row)
        next_page = response.get('next_page')
        if next_page is None:
            return rows
        if type(next_page) is not int or next_page != page + 1:
            raise ValueError('invalid Kontak pagination')
    raise ValueError('Kontak pagination limit exceeded')


def sync_rows(rows, gateway, service_key, request=request_json):
    headers = {'apikey': service_key, 'Authorization': f'Bearer {service_key}',
               'Accept': 'application/json', 'Content-Type': 'application/json'}
    counts = {'inserted': 0, 'unchanged': 0, 'conflict': 0}
    for row in rows:
        params = urllib.parse.urlencode({'state': 'eq.' + row['state'], 'game': 'eq.' + row['game'],
                                         'draw': 'eq.' + row['draw'], 'result_date': 'eq.' + row['result_date'],
                                         'select': 'id,numbers,source,verification_status,verified_at,correction_version', 'limit': '2'})
        url = gateway + '/rest/v1/lottery_results'
        existing = request(url + '?' + params, headers)
        if not isinstance(existing, list) or len(existing) > 1:
            raise ValueError('invalid or duplicate database identity')
        if existing:
            old = existing[0]
            same = old.get('numbers') == row['numbers'] and old.get('source') == row['source'] and all(
                old.get(k) == row[k] for k in ('verification_status', 'verified_at', 'correction_version'))
            counts['unchanged' if same else 'conflict'] += 1
            continue
        try:
            request(url, headers, method='POST', body=row, prefer='return=minimal')
            counts['inserted'] += 1
        except urllib.error.HTTPError as exc:
            if exc.code != 409:
                raise
            # A concurrent writer won the unique identity. Never overwrite it.
            counts['conflict'] += 1
    return counts


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--from', dest='start')
    parser.add_argument('--to', dest='end')
    parser.add_argument('--previous-day', action='store_true')
    args = parser.parse_args()
    if args.previous_day:
        if args.start or args.end:
            parser.error('previous-day cannot be combined with explicit dates')
        args.start = args.end = (datetime.now(ZoneInfo('America/New_York')).date() - timedelta(days=1)).isoformat()
    if not valid_date(args.start) or not valid_date(args.end) or not 0 <= (date.fromisoformat(args.end) - date.fromisoformat(args.start)).days <= 6:
        parser.error('date range must contain one to seven inclusive days')
    root = Path(os.environ.get('BOULIO_DEPLOY_ROOT', ''))
    env = root / '.env'
    if root.is_dir() and env.is_file():
        for line in env.read_text().splitlines():
            if '=' in line and not line.lstrip().startswith('#'):
                key, value = line.split('=', 1)
                os.environ.setdefault(key.strip(), value.strip().strip("\"'"))
    if os.environ.get('BOULIO_KONTAK_SYNC_ENABLED') != 'true':
        raise SystemExit('Kontak synchronization disabled')
    token = os.environ.get('BOULIO_RESULTS_API_KEY', '')
    base = os.environ.get('KONTAK_RESULTS_BASE_URL', '')
    key = os.environ.get('SERVICE_ROLE_KEY', '')
    port = os.environ.get('GATEWAY_PORT', '')
    if len(token) < 32 or not key or not port.isdecimal() or not 1 <= int(port) <= 65535:
        raise SystemExit('server-side synchronization configuration incomplete')
    with open('/run/boulio-kontak-results-sync.lock', 'w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        rows = fetch_all(base, token, args.start, args.end)
        counts = sync_rows(rows, f'http://127.0.0.1:{port}', key)
        print(json.dumps({'eligible': len(rows), **counts}))
        if counts['conflict']:
            raise SystemExit(2)


if __name__ == '__main__':
    main()
