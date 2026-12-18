import re
import sys
from pathlib import Path
from xml.etree import ElementTree

ALLOWED_PHASES = {
    'fixture:sync-bootstrap-ok',
    'fixture:link-open',
    'fixture:link-close',
    'test:enter',
    'test:online',
    'test:note-opened-b',
    'test:baseline-ok',
    'test:offline',
    'test:png-queued',
    'test:offline-verified',
    'test:online-restored',
    'test:verified-1',
    'test:verified-2',
}

ERR_HINTS = (
    'verifyE2eBinary',
    'spawnApp',
    'driverReady',
    'waitForDriver',
    'waitForAppReady',
    'waitForVaultPath',
    'waitForSyncOnline',
    'waitForSyncOffline',
    'waitForSyncedDeviceList',
    'SimulatedServer',
    'workerd',
    'miniflare',
    'esbuild',
    'ECONNREFUSED',
    'EADDRINUSE',
    'EACCES',
    'ENOENT',
    'ETIMEDOUT',
    'timeout',
    'Timed out',
    'SyntaxError',
    'Cannot find module',
    'ERR_MODULE_NOT_FOUND',
    'HarnessError',
    'AssertionError',
    'ExpectError',
    'WebDriver',
    'e2e_app_info',
    'e2e_bootstrap_sync_device',
    'crdt_sync_step_1',
    'tasks_create',
    'buildKind',
    '2026.1218.1',
    'exit code',
    'SIGKILL',
    'SIGTERM',
)


def sanitize(text: str, limit: int = 220) -> str:
    s = re.sub(r'/[^\s:\'"]+', '<path>', text)
    s = re.sub(r'[0-9a-fA-F]{24,}', '<hex>', s)
    s = re.sub(r'\s+', ' ', s).strip()
    return s[:limit]


def diagnose(phase_path: Path, err_path: Path) -> None:
    phases = []
    if phase_path.is_file():
        for line in phase_path.read_text(encoding='utf-8', errors='replace').splitlines():
            tok = line.strip()
            if tok in ALLOWED_PHASES:
                phases.append(tok)
    print(f"A7_PHASES={','.join(phases) if phases else 'none'}")

    reports = sorted(Path('test-results/e2e').glob('results-*.xml'))
    if not reports:
        print('A7_JUNIT=none')
    else:
        for report in reports[:3]:
            try:
                root = ElementTree.parse(report).getroot()
                counts = ' '.join(f"{k}={root.get(k, '?')}" for k in ('tests', 'failures', 'errors', 'skipped'))
                print(f"A7_JUNIT={counts}")
                for tag in ('failure', 'error'):
                    for node in root.findall(f'.//{tag}')[:2]:
                        ftype = sanitize(node.get('type') or tag, 60)
                        msg = sanitize(node.get('message') or (node.text or ''), 220)
                        print(f"A7_JUNIT_ERR={ftype}: {msg}")
            except Exception:
                print('A7_JUNIT=parse_error')

    hints = []
    if err_path.is_file():
        raw = err_path.read_text(encoding='utf-8', errors='replace')
        for h in ERR_HINTS:
            if h in raw:
                hints.append(h)
        print(f"A7_ERR_SIZE={len(raw)}")
    else:
        print('A7_ERR_SIZE=0')
    print(f"A7_ERR_HINTS={','.join(hints) if hints else 'none'}")


if len(sys.argv) == 4 and sys.argv[1] == '--diagnose':
    diagnose(Path(sys.argv[2]), Path(sys.argv[3]))
    raise SystemExit(0)

(report,) = Path('test-results/e2e').glob('results-*.xml')
root = ElementTree.parse(report).getroot()
(suite,) = root.findall('testsuite')
(case,) = suite.findall('testcase')
for node in (root, suite):
    if [node.get(k) for k in ('tests', 'failures', 'errors', 'skipped')] != ['1', '0', '0', '0']:
        raise SystemExit(1)
if not report.name.endswith('-a7.xml') or not suite.get('name', '').endswith('/two-device/a7.e2e.ts'):
    raise SystemExit(1)
if len(case) or case.get('name') != 'offline note edits, task and PNG converge and survive both app restarts':
    raise SystemExit(1)
