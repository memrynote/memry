import os
import signal
import sys
import time
from pathlib import Path

proc = Path('/proc')
parent_ns, port, exe, *args = sys.argv[1:]
ns = os.readlink(proc/'self/ns/pid')
if (os.getpid() != 1 or ns == parent_ns or os.readlink(proc/'self') != '1'
        or os.getuid() == 0 or not exe.endswith('.AppImage')):
    sys.exit(71)


uid, gid = os.getuid(), os.getgid()
if (os.getgroups() or (proc/'self/setgroups').read_text().strip() != 'deny'
        or not gid or os.geteuid() != uid or os.getegid() != gid
        or (proc/'self/uid_map').read_text().split() != [str(uid), str(uid), '1']
        or (proc/'self/gid_map').read_text().split() != [str(gid), str(gid), '1']):
    sys.exit(71)
status = dict(line.split(':', 1) for line in (proc/'self/status').read_text().splitlines())
if (int(status['NoNewPrivs']) != 1 or any(int(status[k], 16) for k in
        ('CapInh', 'CapPrm', 'CapEff', 'CapAmb'))):
    sys.exit(71)


def checked_owner():
    try:
        return owner()
    except PermissionError:
        print('proc-denied', flush=True)
        sys.exit(79)


def owner():
    sockets = []
    for table in ('tcp', 'tcp6'):
        for row in (proc/'net'/table).read_text().splitlines()[1:]:
            fields = row.split()
            addr, p = fields[1].split(':')
            if fields[3] == '0A' and int(p, 16) == int(port):
                sockets.append((addr, fields[9]))
    if len(sockets) != 1 or sockets[0][0] != '0100007F':
        raise RuntimeError('ambiguous or absent listener')
    inode = sockets[0][1]
    found = set()
    for path in proc.glob('[0-9]*'):
        try:
            for fd in (path/'fd').iterdir():
                if os.readlink(fd) == 'socket:['+inode+']':
                    found.add(int(path.name))
        except (FileNotFoundError, ProcessLookupError):
            continue
    if len(found) != 1 or 1 in found:
        print('unowned', flush=True)
        sys.exit(78)
    pid = found.pop()
    if os.readlink(proc/str(pid)/'ns/pid') != ns:
        raise RuntimeError('foreign pid namespace')
    return pid, inode


# Check pidfd availability before admitting a launch.
os.close(os.pidfd_open(1))
print('ready', flush=True)
if os.read(0, 1) != b'G':
    sys.exit(72)
root = os.fork()
if not root:
    null = os.open(os.devnull, os.O_RDWR)
    for n in range(3):
        os.dup2(null, n)
    for sig in (signal.SIGPIPE, signal.SIGXFSZ):
        signal.signal(sig, signal.SIG_DFL)
    os.execve(exe, [exe, *args], os.environ)

if os.read(0, 1) != b'Q':
    sys.exit(73)
identity = checked_owner()
fd = os.pidfd_open(identity[0])
if checked_owner() != identity or os.waitpid(-1, os.WNOHANG)[0]:
    sys.exit(74)
signal.pidfd_send_signal(fd, signal.SIGTERM)
os.close(fd)
deadline = time.monotonic() + 19
seen_root = False
while time.monotonic() < deadline:
    try:
        pid, status = os.waitpid(-1, os.WNOHANG)
    except ChildProcessError:
        if not seen_root:
            sys.exit(75)
        print('reaped', flush=True)
        sys.exit(0)
    if not pid:
        time.sleep(.02)
    elif os.waitstatus_to_exitcode(status) != 0:
        print('bad-status', flush=True)
        sys.exit(76)
    elif pid == root:
        seen_root = True
print('drain-timeout', flush=True)
sys.exit(77)
