import unittest

import cache_oracle as c


class RetryClassificationTests(unittest.TestCase):
    def test_crash_codes_and_bad_alloc(self):
        for code in (3221226505, 0xC0000409, 3221225477, 0xC0000005, -1073740791):
            self.assertTrue(c.is_adb_crash(code, b''), hex(code & 0xffffffff))
        self.assertTrue(c.is_adb_crash(1, b'libc++abi: terminating due to uncaught exception of type std::bad_alloc'))
        self.assertTrue(c.is_adb_crash(1, b'std::bad_alloc'))
        self.assertTrue(c.is_adb_crash(1, b'bad_alloc'))

    def test_ordinary_failures_are_not_crashes(self):
        self.assertFalse(c.is_adb_crash(1, b'cat: No such file or directory'))
        self.assertFalse(c.is_adb_crash(0, b''))
        self.assertFalse(c.is_adb_crash(None, b''))

    def test_transport_errors_trigger_server_restart(self):
        for msg in (b'error: device not found', b'error: no devices/emulators found',
                    b'error: device offline', b'error: device unauthorized',
                    b'error: protocol fault (couldn\'t read status)',
                    b'error: closed', b'cannot connect to daemon'):
            self.assertTrue(c.is_adb_transport_error(msg), msg)
        self.assertFalse(c.is_adb_transport_error(b'cat: No such file or directory'))
        self.assertFalse(c.is_adb_transport_error(b''))


if __name__ == '__main__':
    unittest.main()
