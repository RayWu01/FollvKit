"""Installer version boundaries, including OpenClaw's stricter 2026.10.8 patch floor."""
import os
import shutil
import subprocess
from types import SimpleNamespace
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
BASH = shutil.which('bash')


@pytest.mark.skipif(os.name == 'nt' or not BASH, reason='POSIX installer; PowerShell has separate checks')
@pytest.mark.parametrize('version,expected', [
    ('24.21.0', False), ('24.22.0', False), ('24.22.1', True), ('24.23.0', True),
    ('25.3.0', False), ('26.1.0', False), ('26.12.0', False), ('26.12.1', True), ('27.0.0', True),
])
def test_openclaw_installer_floor_checks_patch_version(version, expected):
    source = (ROOT / 'setup.sh').read_text()
    function = source[source.index('node_version_ok()'):source.index('NODE_OK=false')]
    result = subprocess.run([BASH, '-c', 'CHAT_MODE=http\n' + function + '\nnode_version_ok "$@"',
                             'check', *version.split('.')], timeout=5)
    assert (result.returncode == 0) is expected


@pytest.mark.skipif(os.name == 'nt' or not BASH, reason='POSIX installer')
@pytest.mark.parametrize('version,expected', [('20.18.0', False), ('20.19.0', True), ('22.11.0', False), ('22.12.0', True), ('24.21.0', True)])
def test_web_only_install_keeps_its_own_node_floor(version, expected):
    source = (ROOT / 'setup.sh').read_text()
    function = source[source.index('node_version_ok()'):source.index('NODE_OK=false')]
    result = subprocess.run([BASH, '-c', 'CHAT_MODE=api\n' + function + '\nnode_version_ok "$@"',
                             'check', *version.split('.')], timeout=5)
    assert (result.returncode == 0) is expected


@pytest.mark.parametrize('version,patched,expected', [('24.21.0', False, True), ('24.21.0', True, False),
    ('24.22.0', True, False), ('24.22.1', True, True), ('26.12.0', True, False), ('26.12.1', True, True)])
def test_doctor_keeps_older_release_compatibility_and_checks_stricter_patch(monkeypatch, version, patched, expected):
    from follvkit.commands import doctor
    monkeypatch.setattr(doctor.subprocess, 'run', lambda *a, **k: SimpleNamespace(returncode=0, stdout='v'+version))
    assert doctor._node_version_ok(True, patched) is expected


@pytest.mark.skipif(os.name == 'nt' or not BASH, reason='POSIX installer')
def test_failed_homebrew_node_install_prints_actionable_chinese_guidance(tmp_path):
    """RI-009：Homebrew 不可写时不能只甩原始 Ruby 报错，要给出陌生人也看得懂的下一步。"""
    bin_dir = tmp_path / 'bin'
    bin_dir.mkdir()
    (bin_dir / 'uname').write_text('#!/usr/bin/env bash\necho Darwin\n', encoding='utf-8')
    (bin_dir / 'node').write_text(
        '#!/usr/bin/env bash\nif [ "$1" = "-v" ]; then echo v22.23.1; fi\nexit 0\n',
        encoding='utf-8')
    (bin_dir / 'brew').write_text(
        '#!/usr/bin/env bash\n'
        'echo "Error: /opt/homebrew/Cellar is not writable. Ruby stack trace..." >&2\n'
        'exit 1\n',
        encoding='utf-8')
    for tool in ('uname', 'node', 'brew'):
        (bin_dir / tool).chmod(0o755)
    work = tmp_path / 'repo'
    work.mkdir()
    shutil.copy(ROOT / 'setup.sh', work / 'setup.sh')
    home = tmp_path / 'home'
    home.mkdir()
    proc = subprocess.run(
        [BASH, str(work / 'setup.sh')], cwd=str(work), capture_output=True, text=True,
        timeout=60, errors='replace',
        env={'PATH': f'{bin_dir}:/usr/bin:/bin', 'HOME': str(home), 'TERM': 'dumb'})
    assert proc.returncode != 0, '自动安装失败必须如实以非零退出'
    assert 'Homebrew 自动安装 Node.js 24 失败' in proc.stderr
    assert '请安装 Node.js 24.22.1+' in proc.stderr
    assert 'nvm install 24.22.1' in proc.stderr
    assert '25.x' in proc.stderr, '需要明确说明 Node.js 25.x 不兼容'
    assert '不会修改系统权限' in proc.stderr
