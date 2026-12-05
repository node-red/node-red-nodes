"""Run the real keyboard reader without accessing GPIO or input devices."""
import builtins
import errno
import runpy
import sys
from unittest.mock import Mock, patch

script, event_file, mode = sys.argv[1:]
real_open = builtins.open


def input_open(path, *args, **kwargs):
    if path.startswith('/dev/input/by-path/') and mode == 'denied':
        raise OSError(errno.EACCES, 'Permission denied', path)
    return real_open(event_file if path.startswith('/dev/input/by-path/') else path,
                     *args, **kwargs)


sys.argv = [script, 'kbd', '0']
with patch.dict(sys.modules, {'RPi': Mock(), 'RPi.GPIO': Mock()}), \
        patch('os.path.isdir', return_value=True), \
        patch('subprocess.check_output', return_value=b'test-kbd'), \
        patch('builtins.open', side_effect=input_open):
    runpy.run_path(script, run_name='__main__')
