import importlib.util
import pathlib
import unittest

PATH = pathlib.Path(__file__).resolve().parents[1] / 'scripts' / 'kontak_results_sync.py'
SPEC = importlib.util.spec_from_file_location('kontak_results_sync', PATH)
sync = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(sync)


def component(state='FL', game='pick3', session='midday', digits='007', day='2026-12-12', status='source_matched'):
    return {'state': state, 'game': game, 'draw_date': day, 'draw_session': session,
            'winning_digits': digits, 'source_attribution': 'https://lottery.example/results',
            'verification_status': status,
            'verified_at': '2026-12-13T01:00:00Z' if status == 'formally_verified' else None,
            'correction_version': None}


class SyncTests(unittest.TestCase):
    def test_all_six_states_sessions_and_games(self):
        for state, sessions in sync.SESSIONS.items():
            for session in sessions:
                for game, width in [('pick3', 3), ('pick4', 4)]:
                    item = component(state, game, session, '0' * (width - 1) + '7')
                    row = sync.normalize(item, '2026-12-12', '2026-12-12')
                    self.assertEqual(row['numbers'][0], '0')
                    self.assertEqual(len(row['numbers']), width)
                    self.assertEqual(row['draw'], session.title())

    def test_sunday_schedule(self):
        for state, session in [('TX', 'midday'), ('TX', 'night'), ('TN', 'morning'), ('TN', 'midday')]:
            with self.assertRaises(ValueError):
                sync.normalize(component(state=state, session=session, day='2026-12-13'), '2026-12-13', '2026-12-13')
        self.assertEqual(sync.normalize(component(state='TN', session='evening', day='2026-12-13'), '2026-12-13', '2026-12-13')['draw'], 'Evening')

    def test_pagination_deduplication_and_conflict(self):
        one = component()
        two = component(game='pick4', digits='0004')
        def fetch(url, headers):
            self.assertTrue(headers['Authorization'].startswith('Bearer '))
            return {'results': [one], 'next_page': 2} if 'page=1' in url else {'results': [one, two], 'next_page': None}
        rows = sync.fetch_all('https://kontak.example', 'x' * 32, '2026-12-12', '2026-12-12', fetch)
        self.assertEqual(len(rows), 2)
        changed = dict(one, winning_digits='123')
        def bad(url, headers):
            return {'results': [one], 'next_page': 2} if 'page=1' in url else {'results': [changed], 'next_page': None}
        with self.assertRaises(ValueError):
            sync.fetch_all('https://kontak.example', 'x' * 32, '2026-12-12', '2026-12-12', bad)

    def test_invalid_metadata_and_absent_result(self):
        for change in [{'winning_digits': '07'}, {'verification_status': 'pending'},
                       {'verified_at': '2026-12-13T01:00:00Z'}, {'correction_version': 1}]:
            with self.assertRaises(ValueError):
                sync.normalize(dict(component(), **change), '2026-12-12', '2026-12-12')
        self.assertEqual(sync.fetch_all('https://kontak.example', 'x' * 32, '2026-12-12', '2026-12-12',
                                        lambda *_: {'results': [], 'next_page': None}), [])

    def test_idempotency_conflicts_and_formal_verification(self):
        rows = [sync.normalize(component(status='formally_verified'), '2026-12-12', '2026-12-12')]
        database = []
        def request(url, headers, method='GET', body=None, prefer=None):
            if method == 'GET':
                return list(database)
            database.append(dict(body))
        self.assertEqual(sync.sync_rows(rows, 'http://127.0.0.1:8000', 'key', request)['inserted'], 1)
        self.assertEqual(sync.sync_rows(rows, 'http://127.0.0.1:8000', 'key', request)['unchanged'], 1)
        self.assertEqual(len(database), 1)
        changed = [dict(rows[0], numbers=['1', '2', '3'])]
        self.assertEqual(sync.sync_rows(changed, 'http://127.0.0.1:8000', 'key', request)['conflict'], 1)
        self.assertEqual(database[0]['numbers'], ['0', '0', '7'])
        self.assertEqual(database[0]['verification_status'], 'formally_verified')

    def test_api_failure_does_not_write(self):
        def failed(*_):
            raise OSError('unavailable')
        with self.assertRaises(OSError):
            sync.fetch_all('https://kontak.example', 'x' * 32, '2026-12-12', '2026-12-12', failed)


if __name__ == '__main__':
    unittest.main()
