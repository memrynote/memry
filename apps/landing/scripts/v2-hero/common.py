"""Blender helpers for the v2 hero. Run through render.sh."""

import json
import math
import os
import subprocess

import bpy
import numpy as np
import OpenImageIO as oiio
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
PUBLIC = os.path.normpath(os.path.join(HERE, '../../public/hero-v2/room'))
GEOMETRY = os.path.normpath(os.path.join(HERE, '../../src/v2/hero/geometry'))
WORK = os.environ.get('HERO_WORK', '/tmp/memry-v2-hero')
os.makedirs(WORK, exist_ok=True)

# Draft renders for look-dev: HERO_DRAFT=1 halves the size and the samples.
DRAFT = os.environ.get('HERO_DRAFT') == '1'


def reset(width, height, samples=192):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    prefs = bpy.context.preferences.addons['cycles'].preferences
    prefs.compute_device_type = 'METAL'
    prefs.get_devices()
    for device in prefs.devices:
        device.use = device.type == 'METAL'
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'GPU'
    scene.cycles.samples = max(16, samples // 3) if DRAFT else samples
    scene.cycles.use_denoising = True
    scene.cycles.denoiser = 'OPENIMAGEDENOISE'
    scene.cycles.max_bounces = 8
    scene.cycles.diffuse_bounces = 6
    scene.render.resolution_x = width // 2 if DRAFT else width
    scene.render.resolution_y = height // 2 if DRAFT else height
    scene.render.resolution_percentage = 100
    scene.view_settings.view_transform = 'Raw'
    scene.render.image_settings.file_format = 'OPEN_EXR'
    scene.render.image_settings.color_depth = '32'
    scene.render.image_settings.color_mode = 'RGBA'
    scene.world = bpy.data.worlds.new('World')
    scene.world.use_nodes = True
    return scene


def world(strength, color=(1, 1, 1)):
    background = bpy.context.scene.world.node_tree.nodes['Background']
    background.inputs[0].default_value = (*color, 1)
    background.inputs[1].default_value = strength


def shoot(name):
    """Render and return a linear float array, top row first."""
    path = os.path.join(WORK, name + '.exr')
    bpy.context.scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    return read(path)


def read(path):
    buf = oiio.ImageBuf(path)
    return np.array(buf.get_pixels(oiio.FLOAT)).astype(np.float32)


def write_png(path, array, noise=True):
    """array is 0..1, HxW or HxWxC, already encoded for display."""
    data = np.asarray(array, dtype=np.float32)
    if data.ndim == 2:
        data = data[..., None]
    rng = np.random.default_rng(7)
    data = data * 255.0
    if noise:
        data = data + rng.uniform(-0.5, 0.5, data.shape[:2] + (1,))
    data = np.clip(np.round(data), 0, 255).astype(np.uint8)
    spec = oiio.ImageSpec(data.shape[1], data.shape[0], data.shape[2], oiio.UINT8)
    buf = oiio.ImageBuf(spec)
    buf.set_pixels(oiio.ROI(), data)
    buf.write(path)


def publish(name, array, quality=88, lossless=False, noise=True):
    """Write a web-ready webp to public/hero-v2/room/<name>.webp."""
    png = os.path.join(WORK, name + '.png')
    write_png(png, array, noise)
    os.makedirs(PUBLIC, exist_ok=True)
    target = os.path.join(PUBLIC, name + '.webp')
    args = ['cwebp', '-quiet', '-m', '6']
    args += ['-lossless', '-exact'] if lossless else ['-q', str(quality), '-sharp_yuv']
    subprocess.run([*args, png, '-o', target], check=True)
    print('PUBLISHED', target, os.path.getsize(target) // 1024, 'KB')


def encode(linear, scale=1.0):
    """Linear light to gamma 2.2, so eight bits spend their steps where the eye does."""
    return np.clip(linear / scale, 0, 1) ** (1 / 2.2)


def luma(rgb):
    return rgb[..., 0] * 0.2126 + rgb[..., 1] * 0.7152 + rgb[..., 2] * 0.0722


def save_geometry(name, data):
    """Numbers the page needs from the scene, imported by the hero component."""
    os.makedirs(GEOMETRY, exist_ok=True)
    with open(os.path.join(GEOMETRY, name + '.json'), 'w') as handle:
        json.dump(data, handle, indent=2)
        handle.write('\n')


def material(name, color=(0.8, 0.8, 0.8), roughness=0.6, specular=0.3, **extra):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes['Principled BSDF']
    bsdf.inputs['Base Color'].default_value = (*color, 1)
    bsdf.inputs['Roughness'].default_value = roughness
    bsdf.inputs['Specular IOR Level'].default_value = specular
    for key, value in extra.items():
        bsdf.inputs[key.replace('_', ' ')].default_value = value
    return mat


def emission(name, color=(1, 1, 1), strength=1.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    nodes.clear()
    node = nodes.new('ShaderNodeEmission')
    node.inputs[0].default_value = (*color, 1)
    node.inputs[1].default_value = strength
    out = nodes.new('ShaderNodeOutputMaterial')
    mat.node_tree.links.new(node.outputs[0], out.inputs[0])
    return mat


def mesh(name, verts, faces, mat=None, smooth=True):
    data = bpy.data.meshes.new(name)
    data.from_pydata([tuple(map(float, v)) for v in verts], [], faces)
    data.validate()
    data.update()
    if smooth:
        data.polygons.foreach_set('use_smooth', [True] * len(data.polygons))
    obj = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(obj)
    if mat:
        data.materials.append(mat)
    return obj


def rounded_rect(width, depth, radius, per_corner=12):
    """Counter-clockwise outline centred on the origin."""
    points = []
    hx, hy = width / 2 - radius, depth / 2 - radius
    for cx, cy, start in ((hx, hy, 0), (-hx, hy, 90), (-hx, -hy, 180), (hx, -hy, 270)):
        for step in range(per_corner + 1):
            angle = math.radians(start + 90 * step / per_corner)
            points.append((cx + radius * math.cos(angle), cy + radius * math.sin(angle)))
    return points


def loft(name, rings, mat=None, cap_top=True, cap_bottom=True):
    """Skin a stack of equal-length closed rings of 3D points."""
    count = len(rings[0])
    verts = [p for ring in rings for p in ring]
    faces = []
    for r in range(len(rings) - 1):
        for i in range(count):
            j = (i + 1) % count
            a, b = r * count, (r + 1) * count
            faces.append((a + i, a + j, b + j, b + i))
    if cap_bottom:
        faces.append(tuple(reversed(range(count))))
    if cap_top:
        top = (len(rings) - 1) * count
        faces.append(tuple(range(top, top + count)))
    return mesh(name, verts, faces, mat)


def slab(name, width, height, thickness, radius, mat, bevel=0.012):
    """A thin upright rounded panel facing -Y, bottom edge on z=0."""
    outline = rounded_rect(width, height, radius, 14)
    inset = rounded_rect(width - 2 * bevel, height - 2 * bevel, max(radius - bevel, 1e-3), 14)
    lift = height / 2
    rings = [
        [(x, -thickness / 2, z + lift) for x, z in inset],
        [(x, -thickness / 2 + bevel, z + lift) for x, z in outline],
        [(x, thickness / 2 - bevel, z + lift) for x, z in outline],
        [(x, thickness / 2, z + lift) for x, z in inset],
    ]
    return loft(name, rings, mat)


def area(name, location, target, size, power, shape='RECTANGLE', size_y=None):
    light = bpy.data.lights.new(name, 'AREA')
    light.shape = shape
    light.size = size
    if size_y:
        light.size_y = size_y
    light.energy = power
    obj = bpy.data.objects.new(name, light)
    obj.location = location
    obj.rotation_euler = (Vector(target) - Vector(location)).to_track_quat('-Z', 'Y').to_euler()
    bpy.context.scene.collection.objects.link(obj)
    obj.visible_camera = False
    return obj


def camera(location, target, lens, sensor=36.0, shift=(0, 0)):
    data = bpy.data.cameras.new('Camera')
    data.lens = lens
    data.sensor_width = sensor
    data.sensor_fit = 'HORIZONTAL'
    data.shift_x, data.shift_y = shift
    data.clip_end = 500
    obj = bpy.data.objects.new('Camera', data)
    obj.location = location
    obj.rotation_euler = (Vector(target) - Vector(location)).to_track_quat('-Z', 'Y').to_euler()
    bpy.context.scene.collection.objects.link(obj)
    bpy.context.scene.camera = obj
    bpy.context.view_layer.update()
    return obj


def project(point):
    """World point to 0..1 image coordinates, origin top left."""
    scene = bpy.context.scene
    v = world_to_camera_view(scene, scene.camera, Vector(point))
    return [round(v.x, 6), round(1 - v.y, 6)]
