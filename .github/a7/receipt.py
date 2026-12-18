from pathlib import Path
from xml.etree import ElementTree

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
