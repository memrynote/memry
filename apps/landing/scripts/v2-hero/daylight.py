"""Daylight: one plaster wall, one ledge, and the app leaning against it while the sun crosses.

The page rebuilds the picture as albedo * (sky + sun(hour) + lamp + screen). The sun is a
48-frame sequence of bare light, so the shader can put it at any hour and tint it.
"""

import math
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy
import numpy as np
from common import *

# The framings. `duo` is the desk: the app on a big screen with an iPhone leaning on it.
# `portrait` is a smaller screen alone, for tablets held upright. `pocket` is the iPhone alone, up
# close, for phones.
NAME = next((name for name in ('portrait', 'pocket') if name in sys.argv), 'duo')
DUO = NAME == 'duo'
POCKET = NAME == 'pocket'
SIZE = (1170, 2700) if POCKET else (2560, 1440) if DUO else (1200, 2080)
TILE = (480, 1108) if POCKET else (1024, 576) if DUO else (512, 888)
GRID = (4, 6) if DUO else (8, 3)
FRAMES = 48
HOURS = (6.5, 19.5)

scene = reset(*SIZE, samples=256)
if POCKET:
    camera((0.90, -7.4, 1.12), (0.90, 0, 1.12), 256, shift=(0, -0.28))
elif DUO:
    camera((0.0, -7.4, 0.85), (0.0, 0, 0.85), 58, shift=(0, -0.034))
else:
    camera((0.90, -7.4, 1.18), (0.90, 0, 1.18), 131, shift=(0, -0.05))

rng = random.Random(11)


def plaster(name, color, bump=0.05, scale=2.2):
    mat = material(name, color, roughness=0.92, specular=0.08)
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    coord = nodes.new('ShaderNodeTexCoord')
    trowel = nodes.new('ShaderNodeTexNoise')
    trowel.inputs['Scale'].default_value = scale
    trowel.inputs['Detail'].default_value = 9
    trowel.inputs['Roughness'].default_value = 0.62
    trowel.inputs['Distortion'].default_value = 0.6
    grit = nodes.new('ShaderNodeTexNoise')
    grit.inputs['Scale'].default_value = 90
    grit.inputs['Detail'].default_value = 3
    mix = nodes.new('ShaderNodeMath')
    mix.operation = 'MULTIPLY_ADD'
    mix.inputs[1].default_value = 0.035
    node = nodes.new('ShaderNodeBump')
    node.inputs['Strength'].default_value = 1.0
    node.inputs['Distance'].default_value = bump
    ramp = nodes.new('ShaderNodeMapRange')
    ramp.inputs['From Min'].default_value = 0.3
    ramp.inputs['From Max'].default_value = 0.7
    ramp.inputs['To Min'].default_value = 0.955
    ramp.inputs['To Max'].default_value = 1.03
    tint = nodes.new('ShaderNodeVectorMath')
    tint.operation = 'SCALE'
    tint.inputs[0].default_value = color
    links.new(coord.outputs['Object'], trowel.inputs['Vector'])
    links.new(coord.outputs['Object'], grit.inputs['Vector'])
    links.new(grit.outputs[0], mix.inputs[0])
    links.new(trowel.outputs[0], mix.inputs[2])
    links.new(mix.outputs[0], node.inputs['Height'])
    links.new(trowel.outputs[0], ramp.inputs['Value'])
    links.new(ramp.outputs[0], tint.inputs['Scale'])
    bsdf = nodes['Principled BSDF']
    links.new(tint.outputs[0], bsdf.inputs['Base Color'])
    links.new(node.outputs[0], bsdf.inputs['Normal'])
    return mat


wall_mat = plaster('wall', (0.80, 0.775, 0.735), bump=0.028)
ledge_mat = plaster('ledge', (0.74, 0.71, 0.665), bump=0.012, scale=5)
frame_mat = material('frame', (0.83, 0.82, 0.80), roughness=0.5)
ceramic = plaster('ceramic', (0.70, 0.685, 0.655), bump=0.006, scale=12)
orange = material('orange', (1.0, 0.155, 0.012), roughness=0.55, specular=0.25)
leaf_mat = material('leaf', (0.165, 0.215, 0.12), roughness=0.55, specular=0.3)
leaf_back = material('leaf-back', (0.33, 0.37, 0.27), roughness=0.7, specular=0.1)
twig_mat = material('twig', (0.20, 0.145, 0.10), roughness=0.8)
shade_mat = material('shade', (0.86, 0.845, 0.81), roughness=0.45)

# --- the room -------------------------------------------------------------------------
wall = mesh('wall', [(-9, 0, -4), (9, 0, -4), (9, 0, 9), (-9, 0, 9)], [(0, 1, 2, 3)], wall_mat, smooth=False)


def box(name, x0, x1, y0, y1, z0, z1, mat, bevel=0.012):
    verts = [(x, y, z) for x in (x0, x1) for y in (y0, y1) for z in (z0, z1)]
    faces = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    obj = mesh(name, verts, faces, mat, smooth=False)
    mod = obj.modifiers.new('bevel', 'BEVEL')
    mod.width = bevel
    mod.segments = 4
    return obj


ledge = box('ledge', -9, 9, -0.62, 0.2, -4, 0, ledge_mat, 0.018)

# --- the app, leaning -----------------------------------------------------------------
W = 2.36 if DUO else 1.66
H = W * 1050 / 1700
LEAN = 5.0
frame = slab('frame', W + 0.034, H + 0.034, 0.034, 0.045, frame_mat, bevel=0.006)
frame.location = (0.80 if DUO else 0.90, -0.155, 0.0)
frame.rotation_euler.x = math.radians(-LEAN)
outline = rounded_rect(W, H, 0.03, 14)
face = mesh('face', [(x, -0.0174, z + H / 2 + 0.017) for x, z in outline], [tuple(range(len(outline)))], frame_mat, smooth=False)
face.location = frame.location
face.rotation_euler = frame.rotation_euler


def build_phone(width, x, y, lean):
    """An iPhone on its bottom edge, leaning back. Returns its glass and that glass's height."""
    height = width * 1305 / 600
    rim = width * 0.042
    body_mat = material('phone-body', (0.42, 0.40, 0.375), roughness=0.38, specular=0.4)
    bezel_mat = material('phone-bezel', (0.035, 0.034, 0.033), roughness=0.3, specular=0.3)
    body = slab('phone', width + 2 * rim, height + 2 * rim, 0.052, width * 0.17 + rim, body_mat, bevel=0.012)

    def pane(name, w, h, radius, depth, mat):
        points = rounded_rect(w, h, radius, 18)
        return mesh(name, [(px, -depth, pz + height / 2 + rim) for px, pz in points], [tuple(range(len(points)))], mat, smooth=False)

    inner = rim * 0.62
    bezel = pane('phone-bezel', width + 2 * inner, height + 2 * inner, width * 0.15 + inner, 0.0264, bezel_mat)
    glass = pane('phone-glass', width, height, width * 0.15, 0.0268, frame_mat)
    for part in (body, bezel, glass):
        part.location = (x, y, 0.0)
        part.rotation_euler.x = math.radians(-lean)
    return glass, height, rim


# Every app view in the frame: its glass, and where the corners of that glass are.
VIEWS = []
if not POCKET:
    VIEWS.append((face, W, H, 0.0174, 0.017))
else:
    frame.hide_render = face.hide_render = True
if DUO or POCKET:
    phone_width = 0.54 if POCKET else 0.42
    phone_glass, phone_height, phone_rim = build_phone(phone_width, 0.90 if POCKET else -0.42, -0.30 if POCKET else -0.335, 9 if POCKET else 11)
    VIEWS.append((phone_glass, phone_width, phone_height, 0.0268, phone_rim))


# --- the mark, as an object -----------------------------------------------------------
def build_mark(size, depth):
    k = size / 1280

    def arc(cx, cy, r, a0, a1, steps=36):
        return [(cx + r * math.cos(math.radians(a0 + (a1 - a0) * i / steps)),
                 cy + r * math.sin(math.radians(a0 + (a1 - a0) * i / steps))) for i in range(steps + 1)]

    pages = [(637, -648), *reversed(arc(319, -320, 319, 3, 177)), ]
    pages = [(640, -648)] + arc(959, -320, 319, -0.5, 177) + arc(321, -320, 319, 3, 180.5)
    base = [(0, -1031), (1280, -1031), (1280, -652), (0, -652)]
    curve = bpy.data.curves.new('mark', 'CURVE')
    curve.dimensions = '2D'
    curve.fill_mode = 'BOTH'
    curve.extrude = depth / 2 - 0.004
    curve.bevel_depth = 0.004
    curve.bevel_resolution = 4
    for outline2 in (pages, base):
        s = curve.splines.new('POLY')
        s.points.add(len(outline2) - 1)
        for p, (x, y) in zip(s.points, outline2):
            p.co = ((x - 640) * k, (y + 1031) * k, 0, 1)
        s.use_cyclic_u = True
    obj = bpy.data.objects.new('mark', curve)
    obj.data.materials.append(orange)
    obj.rotation_euler = (math.radians(90), 0, 0)
    scene.collection.objects.link(obj)
    return obj


mark = build_mark(0.27, 0.12)
if DUO:
    mark.location = (-1.80, -0.36, 0.004)
    mark.rotation_euler.z = math.radians(-14)
elif POCKET:
    mark.scale = (0.68, 0.68, 0.68)
    mark.location = (0.51, -0.36, 0.004)
    mark.rotation_euler.z = math.radians(-18)
else:
    mark.scale = (0.8, 0.8, 0.8)
    mark.location = (0.16, -0.40, 0.004)
    mark.rotation_euler.z = math.radians(-18)


# --- turned things --------------------------------------------------------------------
def lathe(name, profile, mat, steps=72):
    """profile: (radius, z) from bottom to top, smoothed as given."""
    rings = [[(r * math.cos(2 * math.pi * i / steps), r * math.sin(2 * math.pi * i / steps), z) for i in range(steps)] for r, z in profile]
    return loft(name, rings, mat)


def smooth_profile(points, steps=9):
    out = []
    for i in range(len(points) - 1):
        p0, p1 = points[max(i - 1, 0)], points[i]
        p2, p3 = points[i + 1], points[min(i + 2, len(points) - 1)]
        for s in range(steps):
            t = s / steps
            out.append(tuple(0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3)
                             for a, b, c, d in zip(p0, p1, p2, p3)))
    out.append(points[-1])
    return out


VASE = (2.0, -0.44) if DUO else (1.335, -0.30) if POCKET else (1.68, -0.40)
vase = lathe('vase', smooth_profile([(0.055, 0.0), (0.095, 0.02), (0.125, 0.10), (0.118, 0.19), (0.066, 0.265), (0.036, 0.315), (0.034, 0.36), (0.042, 0.385)])
             + [(0.034, 0.385), (0.026, 0.36), (0.026, 0.30)], ceramic)
vase.location = (*VASE, 0)
if POCKET:
    vase.scale = (0.72, 0.72, 0.72)

LAMP = (-0.96, -0.34)
lamp_foot = lathe('lamp-foot', smooth_profile([(0.078, 0.0), (0.082, 0.012), (0.05, 0.022), (0.014, 0.04), (0.012, 0.15), (0.012, 0.27)]), frame_mat)
dome = smooth_profile([(0.142, 0.235), (0.150, 0.262), (0.128, 0.325), (0.075, 0.372), (0.004, 0.388)])
lamp_shade = lathe('lamp-shade', [(0.132, 0.232)] + dome, shade_mat)
for part in (lamp_foot, lamp_shade):
    part.location = (*LAMP, 0)
    part.hide_render = not DUO


# --- an olive branch ------------------------------------------------------------------
def leaf(origin, direction, length, width, roll, verts, faces):
    d = Vector(direction).normalized()
    side = d.cross(Vector((0.13, -0.2, 1))).normalized()
    up = side.cross(d)
    side = (side * math.cos(roll) + up * math.sin(roll)).normalized()
    up = side.cross(d)
    n = 7
    start = len(verts)
    for i in range(n + 1):
        t = i / n
        w = width * math.sin(math.pi * t ** 0.82) * (1 - 0.15 * t)
        droop = -0.16 * length * t * t
        mid = Vector(origin) + d * length * t + Vector((0, 0, droop))
        verts.append(mid - side * w + up * w * 0.32)
        verts.append(mid)
        verts.append(mid + side * w + up * w * 0.32)
    for i in range(n):
        for j in range(2):
            a = start + i * 3 + j
            faces.append((a, a + 1, a + 4, a + 3))


def branch(root, seeds):
    verts, faces = [], []
    for heading, length, curl in seeds:
        curve = bpy.data.curves.new('twig', 'CURVE')
        curve.dimensions = '3D'
        curve.bevel_depth = 0.0042
        curve.use_fill_caps = True
        points = []
        pos = Vector(root)
        d = Vector(heading).normalized()
        n = 26
        for i in range(n + 1):
            points.append(pos.copy())
            pos = pos + d * (length / n)
            d = (d + Vector(curl) / n + Vector([rng.uniform(-1, 1) * 0.035 for _ in range(3)])).normalized()
            if i > n * 0.24 and i % 2 == 0:
                for sign in (-1, 1):
                    out = d.cross(Vector((0.2, 1, 0.1))).normalized() * sign
                    aim = d * 0.75 + out * rng.uniform(0.6, 1.0) + Vector((rng.uniform(-.2, .2), rng.uniform(-.5, .3), rng.uniform(-.1, .25)))
                    size = rng.uniform(0.095, 0.15) * (1.1 - 0.35 * i / n) * (0.7 if POCKET else 1)
                    leaf(pos, aim, size, size * rng.uniform(0.11, 0.15), rng.uniform(-0.8, 0.8), verts, faces)
        s = curve.splines.new('POLY')
        s.points.add(len(points) - 1)
        for i, (p, q) in enumerate(zip(s.points, points)):
            p.co = (*q, 1)
            p.radius = 1.15 - 0.85 * i / n
        obj = bpy.data.objects.new('twig', curve)
        obj.data.materials.append(twig_mat)
        scene.collection.objects.link(obj)
    leaves = mesh('leaves', verts, faces, leaf_mat)
    return leaves


STEMS = [
    ((-0.05, 0.02, 1.0), 0.66, (-0.16, -0.05, 0.0)),
    ((0.12, -0.04, 1.0), 0.54, (0.10, -0.08, 0.0)),
    ((0.30, 0.04, 1.0), 0.44, (0.30, -0.05, -0.2)),
] if POCKET else [
    # Beside the bigger screen the long stem stands up, so it frames the view and does not cross it.
    ((-0.06, 0.02, 1.0), 1.08, (-0.30, -0.05, -0.05)) if DUO else ((-0.32, 0.02, 1.0), 1.02, (-0.62, -0.05, -0.30)),
    ((0.10, -0.06, 1.0), 0.98, (-0.24, -0.10, 0.05)),
    ((0.34, 0.06, 1.0), 0.80, (0.45, -0.05, -0.35)),
    ((-0.02, 0.10, 1.0), 0.62, (-0.30, 0.0, 0.0)) if DUO else ((-0.10, 0.10, 1.0), 0.62, (-0.75, 0.0, -0.2)),
]
branch((VASE[0], VASE[1], 0.22 if POCKET else 0.30), STEMS)

# --- the window the sun comes through (never in frame) -----------------------------------
gobo = bpy.data.objects.new('gobo', None)
scene.collection.objects.link(gobo)
black_mat = material('gobo', (0, 0, 0), roughness=1, specular=0)
pane, bar, cols, rows = 0.70, 0.06, 2, 3
gw = cols * pane + (cols - 1) * bar
gh = rows * pane + (rows - 1) * bar
blockers = []


def plate(x0, x1, z0, z1, y=0.0):
    obj = mesh('blocker', [(x0, y, z0), (x1, y, z0), (x1, y, z1), (x0, y, z1)], [(0, 1, 2, 3)], black_mat, smooth=False)
    obj.parent = gobo
    obj.visible_camera = False
    obj.visible_diffuse = False
    obj.visible_glossy = False
    blockers.append(obj)


FAR = 16
plate(-FAR, -gw / 2, -FAR, FAR); plate(gw / 2, FAR, -FAR, FAR)
plate(-gw / 2, gw / 2, gh / 2, FAR); plate(-gw / 2, gw / 2, -FAR, -gh / 2)
for c in range(1, cols):
    x = -gw / 2 + c * pane + (c - 0.5) * bar
    plate(x - bar / 2, x + bar / 2, -gh / 2, gh / 2)
for r in range(1, rows):
    z = -gh / 2 + r * pane + (r - 0.5) * bar
    plate(-gw / 2, gw / 2, z - bar / 2, z + bar / 2)

# A tree outside: soft leaf shadows over part of the light.
tv, tf = [], []
for _ in range(150):
    a = rng.uniform(0, 1)
    origin = (-0.95 + 1.5 * a + rng.gauss(0, 0.22), rng.uniform(-0.75, -0.2), 1.25 - 1.7 * a * rng.uniform(0.35, 1.0) + rng.gauss(0, 0.16))
    leaf(origin, (rng.uniform(-1, 1), rng.uniform(-.4, .4), rng.uniform(-1.2, 0.3)), rng.uniform(0.13, 0.24), rng.uniform(0.028, 0.045), rng.uniform(-1.5, 1.5), tv, tf)
tree = mesh('tree', tv, tf, black_mat)
tree.parent = gobo
for obj in (tree,):
    obj.visible_camera = obj.visible_diffuse = obj.visible_glossy = False
    blockers.append(obj)

if POCKET:
    # Up close the whole window has to fit beside one phone.
    gobo.scale = (0.56, 0.56, 0.56)

# --- lights ------------------------------------------------------------------------------
sun = bpy.data.lights.new('sun', 'SUN')
sun.angle = math.radians(1.15)
sun_obj = bpy.data.objects.new('sun', sun)
scene.collection.objects.link(sun_obj)

sky = area('sky', (-3.2, -4.6, 2.6), (0.2, 0, 0.7), 3.0, 0)
bulb = bpy.data.lights.new('bulb', 'POINT')
bulb.shadow_soft_size = 0.05
bulb_obj = bpy.data.objects.new('bulb', bulb)
bulb_obj.location = (LAMP[0], LAMP[1], 0.215)
scene.collection.objects.link(bulb_obj)
bulb_obj.hide_render = not DUO
bulb_obj.visible_camera = False


def only(which):
    for obj in blockers:
        obj.hide_render = which != 'sun'
    sun.energy = 0
    sky.data.energy = 0
    bulb.energy = 0
    world(0)
    for glass, *_ in VIEWS:
        glass.data.materials[0] = frame_mat
    lamp_shade.data.materials[0] = shade_mat
    lamp_foot.data.materials[0] = frame_mat
    if which == 'sky':
        sky.data.energy = 210
        world(0.26)
    if which == 'lamp':
        bulb.energy = 7.5
        lamp_shade.data.materials[0] = emission('shade-lit', strength=0.62)
        # The stem runs through the bulb, and nothing lights what is inside a light.
        lamp_foot.data.materials[0] = emission('stem-lit', strength=0.5)
        if not DUO:
            sky.data.energy = 26
    if which == 'screen':
        for glass, *_ in VIEWS:
            glass.data.materials[0] = emission('face-lit', strength=1.0)


def place_sun(hour):
    """Left of the camera in the morning, over it at noon, right of it by evening."""
    t = (hour - HOURS[0]) / (HOURS[1] - HOURS[0])
    azimuth = math.radians(56 - 112 * t)
    elevation = math.radians(9 + 33 * math.sin(math.pi * t) ** 0.9)
    d = Vector((math.sin(azimuth) * math.cos(elevation), math.cos(azimuth) * math.cos(elevation), -math.sin(elevation)))
    sun_obj.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
    facing = max(d.y, 0.3)
    sun.energy = 3.2 / facing
    # The window follows the light so its patch stays on the wall, drifting right to left.
    high = math.sin(math.pi * t)
    if DUO:
        centre_x, centre_z = 0.95 - 1.75 * t, 1.05 - 0.28 * high
    elif POCKET:
        centre_x, centre_z = 1.10 - 0.42 * t, 1.02 - 0.12 * high
    else:
        centre_x, centre_z = 1.25 - 0.8 * t, 1.15 - 0.2 * high
    gobo.location = Vector((centre_x, 0, centre_z)) - d * ((1.9 if POCKET else 3.4) / d.y)
    gobo.rotation_euler.z = -azimuth * 0.86


def shoot_layers(name):
    settings = scene.render.image_settings
    settings.media_type = 'MULTI_LAYER_IMAGE'
    path = os.path.join(WORK, name + '.exr')
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    settings.media_type = 'IMAGE'
    settings.file_format = 'OPEN_EXR'
    settings.color_depth = '32'
    return layer(path, 'Combined'), layer(path, 'Denoising Albedo')


def layer(path, part, size=None):
    """One RGB pass out of a multi-part EXR, optionally resized."""
    for index in range(oiio.ImageBuf(path).nsubimages):
        buf = oiio.ImageBuf(path, index, 0)
        if any(f'.{part}.' in name for name in buf.spec().channelnames):
            if size:
                buf = oiio.ImageBufAlgo.resize(buf, roi=oiio.ROI(0, size[0], 0, size[1]))
            return np.array(buf.get_pixels(oiio.FLOAT)).astype(np.float32)[..., :3]
    raise LookupError(part)


bpy.context.view_layer.cycles.denoising_store_passes = True

if 'look' in sys.argv:
    # One composited frame for look-dev.
    only('sky')
    sky_rgb, albedo = shoot_layers('look-sky')
    frames = []
    for hour in (8.0, 12.5, 17.5):
        only('sun')
        place_sun(hour)
        s = shoot('look-sun')[..., :3]
        frames.append(encode(sky_rgb * 0.55 + s * np.array((1.0, 0.86, 0.68)), 1.0))
    only('lamp')
    frames.append(encode(sky_rgb * np.array((0.05, 0.06, 0.09)) + shoot('look-lamp')[..., :3] * np.array((1.0, 0.6, 0.3)), 1.0))
    grid = np.concatenate([np.concatenate(frames[:2], 1), np.concatenate(frames[2:], 1)], 0)
    write_png(os.path.join(WORK, 'look.png'), grid)
    sys.exit(0)

only('sky')
sky_rgb, albedo = shoot_layers(f'{NAME}-sky')
floor = np.maximum(luma(albedo), 0.03)
publish(f'{NAME}-albedo', encode(albedo, 1.0), 88)
scales = {}


def bare(rgb):
    """Light alone: the picture divided by its own colour."""
    return luma(rgb) / floor


for which, rgb in (('sky', sky_rgb), ('lamp', None), ('screen', None)):
    if rgb is None:
        only(which)
        rgb = shoot(f'{NAME}-{which}')[..., :3]
    light = bare(rgb)
    scales[which] = round(float(np.percentile(light, 99.5 if which == 'sky' else 98.5)) * 1.1, 5)
    publish(f'{NAME}-{which}', encode(light, scales[which]), 82)

# Matte of the glass, with leaves in front of it cut out. A second view goes in the green channel.
only('none')
scene.cycles.use_denoising = False
keep = {obj.name: list(obj.data.materials) for obj in scene.objects if obj.type in {'MESH', 'CURVE'}}
black = emission('black', (0, 0, 0), 0)
for obj in scene.objects:
    if obj.type in {'MESH', 'CURVE'} and len(obj.data.materials):
        obj.data.materials[0] = black
for (glass, *_), color in zip(VIEWS, ((1, 0, 0), (0, 1, 0))):
    glass.data.materials[0] = emission('matte', color)
matte = np.clip(shoot(f'{NAME}-glass')[..., :3], 0, 1)
if len(VIEWS) == 1:
    publish(f'{NAME}-glass', matte[..., 0], 92)
else:
    publish(f'{NAME}-glass', matte, lossless=True, noise=False)
for obj in scene.objects:
    if obj.name in keep and len(obj.data.materials):
        obj.data.materials[0] = keep[obj.name][0]
scene.cycles.use_denoising = True

# The sun, hour by hour.
bpy.context.view_layer.update()
bpy.context.view_layer.cycles.denoising_store_passes = False
quads = [[project(glass.matrix_world @ Vector((x, -depth, z + foot))) for x, z in ((-w / 2, h), (w / 2, h), (w / 2, 0), (-w / 2, 0))]
         for glass, w, h, depth, foot in VIEWS]
tile = tuple(v // 2 for v in TILE) if DRAFT else TILE
scene.render.resolution_x, scene.render.resolution_y = tile
scene.cycles.samples = 48 if DRAFT else 160
small_albedo = layer(os.path.join(WORK, f'{NAME}-sky.exr'), 'Denoising Albedo', tile)
small_floor = np.maximum(luma(small_albedo), 0.03)

lights = []
for index in range(FRAMES):
    only('sun')
    place_sun(HOURS[0] + (HOURS[1] - HOURS[0]) * index / (FRAMES - 1))
    lights.append(luma(shoot(f'{NAME}-sun')[..., :3]) / small_floor)
    if index % 12 == 0:
        print('NOTE sun', index)
scales['sun'] = round(float(np.percentile(np.stack(lights[::4]), 99.6)) * 1.08, 5)
per_sheet = GRID[0] * GRID[1]
for sheet in range(FRAMES // per_sheet):
    rows_out = []
    for r in range(GRID[1]):
        at = sheet * per_sheet + r * GRID[0]
        rows_out.append(np.concatenate(lights[at:at + GRID[0]], 1))
    publish(f'{NAME}-sun-{sheet}', encode(np.concatenate(rows_out, 0), scales['sun']), 74)

save_geometry(NAME, {
    'aspect': round(SIZE[0] / SIZE[1], 5),
    'window': quads[0],
    **({'phone': quads[1]} if len(quads) > 1 else {}),
    'scales': scales,
    'tile': list(TILE),
    'grid': list(GRID),
    'frames': FRAMES,
    'hours': list(HOURS),
    'ledge': project((0, -0.62, 0))[1],
})
