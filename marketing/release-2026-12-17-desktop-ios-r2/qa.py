"""Extract picture and audio evidence from the final mux (Python standard library)."""
import array
from concurrent.futures import ThreadPoolExecutor
import json
import math
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parent
TL = json.loads((ROOT / 'timeline.js').read_text().split('=', 1)[1].strip().rstrip(';'))
VIDEO = ROOT / 'memrynote-release-2026-12-17-desktop-ios-r2.mp4'
OUT = ROOT / 'qa'


def run(*args):
    return subprocess.run(args, check=True, capture_output=True)


def sheet(name, times, width, columns):
    with TemporaryDirectory(prefix='memry-combined-qa-') as tmp:
        def extract(t):
            frame = Path(tmp) / f'{t:06.2f}.png'
            run('ffmpeg', '-v', 'error', '-ss', f'{max(0, t - 0.0002):.4f}', '-i', str(VIDEO), '-frames:v', '1',
                '-vf', f'scale={width}:-1:flags=lanczos', '-threads:v', '1', str(frame))
            return ('-label', f'{t:.2f} s', str(frame))

        with ThreadPoolExecutor(max_workers=4) as pool:
            frames = [arg for frame in pool.map(extract, times) for arg in frame]
        run('magick', 'montage', '-font', 'Helvetica', '-pointsize', '16', '-fill', '#eee', *frames,
            '-tile', f'{columns}x', '-geometry', '+4+4', '-background', '#292623', str(OUT / f'{name}.jpg'))


def around(times):
    return sorted({round(t + offset / 100, 2) for t in times for offset in range(-20, 31, 10)})


def audio():
    result = run('ffmpeg', '-hide_banner', '-nostats', '-i', str(VIDEO),
                 '-af', 'ebur128=peak=true:framelog=quiet', '-f', 'null', '-')
    summary = result.stderr.decode().split('Summary:')[-1].split('[out#')[0].strip()
    pcm = array.array('f', run('ffmpeg', '-v', 'error', '-i', str(VIDEO), '-vn', '-ac', '2', '-ar', '48000',
                               '-f', 'f32le', '-').stdout)
    if sys.byteorder != 'little':
        pcm.byteswap()
    samples_per_bar = 2 * 48000 * 4 * 60 // TL['bpm']
    report = [summary, '', 'Two-second bars, stereo RMS dBFS:']
    for i in range(0, len(pcm), samples_per_bar):
        block = pcm[i:i + samples_per_bar]
        db = 10 * math.log10(max(1e-12, sum(s * s for s in block) / len(block)))
        report.append(f'{i / 96000:02.0f}–{(i + len(block)) / 96000:02.0f}: {db:+5.1f}')
    (OUT / 'audio.txt').write_text('\n'.join(report) + '\n')
    run('ffmpeg', '-y', '-v', 'error', '-i', str(VIDEO), '-filter_complex',
        '[0:a]asplit[a][b];[a]showspectrumpic=s=1440x420:legend=0[spec];'
        '[b]showwavespic=s=1440x250:colors=0xff671a|0xbcbab6[wave];[spec][wave]vstack',
        '-frames:v', '1', str(OUT / 'audio.png'))


def main():
    if [clip['id'] for clip in TL['ios']['clips']] != TL['ios']['expected']:
        raise SystemExit('Missing verified iOS action in the timeline.')
    OUT.mkdir(exist_ok=True)
    info = json.loads(run('ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', str(VIDEO)).stdout)
    v, a = info['streams']
    assert (v['width'], v['height'], v['avg_frame_rate']) == (1920, 1080, f"{TL['fps']}/1")
    assert int(v['nb_frames']) == TL['dur'] * TL['fps']
    assert float(v['duration']) == float(a['duration']) == TL['dur']
    (OUT / 'ffprobe.json').write_text(json.dumps(info, indent=2) + '\n')
    sheet('overview-1fps', range(TL['dur']), 300, 7)
    for title, times in {
        'opening': [TL['open']['dive'][0], TL['repeat']['start']],
        'desktop-cuts': [TL[k]['start'] for k in ('remind', 'task', 'rename')],
        'desktop-save': [TL['repeat']['choose'], TL['remind']['save'], TL['rename']['enter']],
        'desktop-input': [TL['repeat']['menu'], TL['remind']['menu'], TL['task']['drop'], TL['rename']['edit']],
        'ios-cuts': [c['start'] for c in TL['ios']['clips']] + [TL['end']['start']],
        'closing': [sum(TL['end']['fade']) / 2],
    }.items():
        sheet(title, around(times), 390, 4)
    phone_times = [6.0, 9.0, 16.85, 25.25, 27.45, TL['end']['meta'] + 1.25]
    sheet('readability-390', phone_times, 390, 3)
    for clip in TL['ios']['clips']:
        name = clip['id']
        sheet(f'{name}-390', clip['reviewFrames'], 390, 3)
        sheet(f'{name}-actions', around(t for t, _ in clip['actions']), 390, 4)
        cuts = [clip['camera'][0][0], *clip.get('cuts', [])]
        sheet(f'{name}-cut-60fps', [cut + frame / TL['fps'] for cut in cuts for frame in range(-4, 5)], 390, 3)
    audio()


if __name__ == '__main__':
    main()
