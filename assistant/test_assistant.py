"""Hermetic account/timer integration checks; never sends Discord or production requests."""
import asyncio
import contextlib
import io
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

import cloud
import coccion
from jarvis import Assistant, to_command

BATCH = '11111111-2222-4333-8444-555555555555'


class FakeClient:
    def __init__(self):
        self.events = []
        self.fail = False
        self.fail_after_insert = False

    def request(self, path, method='GET', body=None):
        if self.fail:
            raise RuntimeError('offline')
        if method == 'POST':
            self.events.append(body)
            if self.fail_after_insert:
                self.fail_after_insert = False
                raise RuntimeError('reply lost after commit')
            return body
        if path.endswith('/assistant'):
            return {'guidance': {'status': 'fermenting'}}
        return {'events': self.events}


class OutboxTests(unittest.TestCase):
    def test_claude_uses_the_callers_profile_or_its_normal_default(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertNotIn('CLAUDE_CONFIG_DIR', Assistant('example recipe').env)
        with patch.dict(os.environ, {'CLAUDE_CONFIG_DIR': '/tmp/custom-profile'}):
            self.assertEqual(Assistant('example recipe').env['CLAUDE_CONFIG_DIR'], '/tmp/custom-profile')

    def test_only_confirmed_events_leave_the_machine_and_failed_records_survive(self):
        with tempfile.TemporaryDirectory() as root:
            client = FakeClient()
            client.fail = True
            s = cloud.CloudSession(client, BATCH, Path(root))
            s.enqueue('answer', text='model suggestion')
            s.enqueue('step', text='timer announcement')
            s.enqueue('phase_end')
            self.assertFalse(s.path.exists())
            with contextlib.redirect_stdout(io.StringIO()):
                s.enqueue('measurement', sg=1.012, fermenterId='A')
                s.close()
            self.assertEqual(len(s.path.read_text().splitlines()), 1)
            self.assertEqual(s.path.stat().st_mode & 0o777, 0o600)
            self.assertEqual(client.events, [])
            client.fail = False
            self.assertEqual(s.flush(), 1)
            self.assertEqual(client.events[0]['kind'], 'measurement')
            self.assertEqual(client.events[0]['data']['fermenterId'], 'A')
            self.assertEqual(s.path.read_text(), '')

    def test_lost_response_is_deduplicated_before_explicit_retry(self):
        with tempfile.TemporaryDirectory() as root:
            client = FakeClient()
            client.fail_after_insert = True
            s = cloud.CloudSession(client, BATCH, Path(root))
            with contextlib.redirect_stdout(io.StringIO()):
                s.enqueue('note', text='Confirmed note')
                s.close()
            self.assertEqual(len(client.events), 1)
            self.assertTrue(s.path.read_text())
            s.flush()
            self.assertEqual(len(client.events), 1)
            self.assertEqual(s.path.read_text(), '')

    def test_no_credential_over_http_or_in_url(self):
        for base in ['http://example.com', 'https://user:pass@example.com', 'https://example.com?token=secret']:
            with self.assertRaises(ValueError):
                cloud.AccountClient(base, 'test-token')
        cloud.AccountClient('http://127.0.0.1:3000', 'test-token')
        with self.assertRaises(ValueError):
            cloud.identifier('../../other')


class TimerTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.p = patch.object(coccion, 'LOGS', Path(self.temp.name))
        self.p.start()
        timeline = {'title': '../../unsafe/title', 'phases': [{'id': 'boil', 'durationMin': 1}]}
        self.timer = coccion.Timer(timeline, coccion.Voice('test', mute=True), None, 1, None)
        self.timer.announce = AsyncMock()
        self.recorded = []
        class Sink:
            summary = ''
            def enqueue(_, kind, **kw):
                self.recorded.append((kind, kw))
        self.timer.cloud = Sink()

    async def asyncTearDown(self):
        self.p.stop()
        self.temp.cleanup()

    async def test_measurements_and_actual_hops_need_explicit_commands(self):
        await self.timer.handle('medicion sg=1.012 tempC=20 fermentador=A')
        self.assertEqual(self.recorded[-1][1]['sg'], 1.012)
        self.assertEqual(self.recorded[-1][1]['fermenterId'], 'A')
        before = len(self.recorded)
        await self.timer.handle('medicion sg=nan')
        self.assertEqual(len(self.recorded), before)
        await self.timer.handle('dryhop Citra 15 A')
        self.assertEqual(self.recorded[-1][0], 'addition')
        self.assertEqual(self.recorded[-1][1]['amountG'], 15)
        self.assertEqual(to_command('medicion sg=1.012'), 'medicion sg=1.012')
        self.assertEqual(await self.timer.voice.render('must not call TTS'), None)
        self.assertEqual(self.timer.log_path.parent, Path(self.temp.name))

    async def test_ack_records_confirmed_text_and_exit_is_graceful(self):
        self.timer.pending = [{'text': 'Add 15 g Citra'}]
        await self.timer.handle('listo')
        self.assertEqual(self.recorded[-1], ('ack', {'steps': ['Add 15 g Citra']}))
        self.assertEqual(self.timer.pending, [])
        await self.timer.handle('salir')
        self.assertTrue(self.timer.stop_event.is_set())


if __name__ == '__main__':
    unittest.main()
