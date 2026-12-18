import pathlib, stat, sys
root = pathlib.Path('squashfs-root')
if not root.is_dir() or root.is_symlink(): sys.exit(1)
matches = []
for folder in (root, root / 'usr/bin'):
    if folder.resolve() != pathlib.Path.cwd() / folder: continue
    asar = folder / 'resources/app.asar'
    if not asar.is_file() or asar.resolve() != pathlib.Path.cwd() / asar: continue
    for path in folder.iterdir():
        if path.name.lower() != 'memrynote' or path.is_symlink() or not path.is_file(): continue
        if not (path.stat().st_mode & stat.S_IXUSR): continue
        with path.open('rb') as stream:
            header = stream.read(20)
        if header[:6] == b'\x7fELF\x02\x01' and header[18:20] == b'\x3e\x00':
            matches.append(path)
if len(matches) != 1: sys.exit(1)
print(matches[0].resolve())
