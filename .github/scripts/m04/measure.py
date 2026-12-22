"""One-off #4888 receipt. Flite slt on story.txt, ffmpeg atempo=0.833, trimmed to 960000 samples."""
import difflib
import hashlib
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import threading
import time
import wave

HERE = Path(__file__).resolve().parent
WORKER = Path('payload/memry-ml-worker.exe').resolve()
MODEL = Path('ggml-small.bin').resolve()
WAV = HERE / 'minute.wav'


def record(**data):
    line = json.dumps(data)
    print(line, flush=True)
    with open('outcomes.jsonl', 'a', encoding='utf8') as out:
        print(line, file=out)


def verify(path, expected):
    with path.open('rb') as f:
        digest = hashlib.sha256()
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            digest.update(chunk)
    record(file=path.name, bytes=path.stat().st_size, sha256=digest.hexdigest())
    if digest.hexdigest() != expected:
        raise ValueError(f'{path.name} digest mismatch')


def check_audio():
    verify(WAV, 'd2c7cd86e329e2fbb3fe29756a7d44d2ba8502f64b62a3d330cc5d99f2bfaa94')
    with wave.open(str(WAV)) as w:
        if w.getparams()[:5] != (1, 2, 16000, 960000, 'NONE'):
            raise ValueError('Expected one minute of mono PCM16 at 16 kHz')
        seconds = [w.readframes(16000) for _ in range(60)]
        if len(set(seconds)) != 60 or any(len(s) != 32000 or not any(s) for s in seconds):
            raise ValueError('Repeated, silent or truncated second')
    record(seconds=60, unique_seconds=60, frames=960000, rate=16000)


def words(text):
    return re.findall('[a-z]+', text.lower().replace('streetlights', 'street lights'))


def coverage(text):
    sections = [words(line) for line in (HERE / 'story.txt').read_text().splitlines()]
    reference = sum(sections, [])
    actual = words(text)
    aligned = difflib.SequenceMatcher(None, reference, actual, autojunk=False)
    hits = set()
    for start, _, size in aligned.get_matching_blocks():
        hits.update(range(start, start + size))
    scores = []
    offset = 0
    for section in sections:
        scores.append(len(hits.intersection(range(offset, offset + len(section)))) / len(section))
        offset += len(section)
    ending = re.search(r'\bbridge\b.*\bstreet lights\b.*\bglow\b', ' '.join(actual))
    return scores, min(scores) >= 0.75 and bool(ending)


def string(value):
    data = str(value).encode()
    return struct.pack('>I', len(data)) + data


def request(child, op, ident, body=b''):
    child.stdin.write(struct.pack('>IBI', 5 + len(body), op, ident) + body)
    child.stdin.flush()


def response(child, ident):
    size, op, received = struct.unpack('>IBI', child.stdout.read(9))
    if received != ident or not 5 <= size <= 2 ** 20:
        raise ValueError(f'Bad frame: {size}, {op}, {received}')
    body = child.stdout.read(size - 5)
    if len(body) != size - 5:
        raise ValueError('Truncated response')
    return op, body


def stats(pid):
    command = f'Get-Process -Id {pid} | Select-Object CPU,WorkingSet64,PeakWorkingSet64 | ConvertTo-Json -Compress'
    return json.loads(subprocess.check_output(['pwsh', '-NoProfile', '-Command', command]))


def measure(child):
    if response(child, 0) != (0x80, b''):
        raise ValueError('Expected READY')
    model = string(MODEL)
    started = time.perf_counter()
    request(child, 0x18, 1, model)
    op, body = response(child, 1)
    record(pid=child.pid, load_seconds=time.perf_counter() - started, op=op, detail=body[4:].decode())
    if op != 0x84:
        raise ValueError('Model load failed')
    payload = model + string('en') + WAV.read_bytes()
    passed = []
    before = stats(child.pid)
    for trial in range(4):
        started = time.perf_counter()
        request(child, 0x19, trial + 2, payload)
        op, body = response(child, trial + 2)
        elapsed = time.perf_counter() - started
        text = body[4:].decode()
        scores, valid = coverage(text)
        valid = valid and op == 0x82 and body == string(text)
        record(trial=trial, warmup=trial == 0, seconds=elapsed, rtf=elapsed / 60,
               op=op, bytes=len(body[4:]), transcript=text, section_recall=scores, valid=valid)
        after = stats(child.pid)
        record(trial=trial, cpu_seconds=after['CPU'] - before['CPU'], memory=after)
        before = after
        if trial == 0:
            warmed = valid
        else:
            passed.append(valid and elapsed < 60)
    request(child, 0x0f, 6)
    code = child.wait(timeout=15)
    record(warmed=warmed, passed=passed, exit_code=code)
    return warmed and all(passed) and code == 0


def main():
    check_audio()
    verify(MODEL, '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b')
    verify(WORKER, 'af878b30036d2d1ce8542ccce816df556cef84b58fd4538cf9b6efd1f92911f5')
    with WORKER.open('rb') as exe:
        exe.seek(60)
        exe.seek(int.from_bytes(exe.read(4), 'little'))
        if exe.read(6) != b'PE\0\0\x64\xaa':
            raise ValueError('Not an ARM64 PE')
    record(os_arch=os.environ['RUNNER_ARCH'], machine='0xaa64', cores=os.cpu_count())
    with subprocess.Popen([WORKER, '--pdfium-dir', WORKER.parent], stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE) as child:
        guard = threading.Timer(720, child.kill)
        guard.start()
        try:
            if not measure(child):
                raise SystemExit('Not all three valid trials finished under 60 seconds')
        finally:
            guard.cancel()
            if child.poll() is None:
                child.kill()


if __name__ == '__main__':
    main()
