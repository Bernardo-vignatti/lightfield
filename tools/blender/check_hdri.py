"""Validates LightField exports inside Blender (background mode). Prints one JSON line per file.

  blender --background --factory-startup --python tools/blender/check_hdri.py -- file1.exr file2.hdr ...

For each file: loads it, checks float/linear, pixel statistics, values above 1.0 (real HDR), then lights
a white diffuse sphere with it in Cycles and measures the lit/shadow ratio (an LDR map gives a low ratio).
"""
import json
import os
import sys

import bpy
import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
from lightfield_world import setup_world  # noqa: E402


def stats(img):
    w, h = img.size
    px = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(px)
    rgb = px.reshape(h, w, 4)[..., :3]
    lum = rgb @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
    pos = lum[lum > 0]
    return rgb, {
        "size": [w, h], "aspect": round(w / h, 4), "is_float": img.is_float, "colorspace": img.colorspace_settings.name,
        "channels": img.channels, "max": float(lum.max()), "mean": float(lum.mean()),
        "fraction_above_1": float((lum > 1.0).mean()),
        "dynamic_range_stops": float(np.log2(np.percentile(pos, 99.99) / np.percentile(pos, 0.01))) if pos.size else 0.0,
        "nan_or_inf": int((~np.isfinite(rgb)).sum()),
    }


def render_probe():
    scene = bpy.context.scene
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o)
    bpy.ops.mesh.primitive_uv_sphere_add(radius=1, segments=48, ring_count=24)
    mat = bpy.data.materials.new("probe")
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (0.8, 0.8, 0.8, 1)
    bsdf.inputs["Roughness"].default_value = 1.0
    bpy.context.active_object.data.materials.append(mat)
    cam_data = bpy.data.cameras.new("cam")
    cam = bpy.data.objects.new("cam", cam_data)
    scene.collection.objects.link(cam)
    cam.location = (0, -6, 0)
    cam.rotation_euler = (1.5708, 0, 0)
    cam_data.lens = 70
    scene.camera = cam
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 64
    scene.render.resolution_x = scene.render.resolution_y = 96
    scene.render.film_transparent = True
    scene.view_settings.view_transform = "Standard"
    path = os.path.join(bpy.app.tempdir, "lf_probe.exr")
    scene.render.image_settings.file_format = "OPEN_EXR"
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    out = bpy.data.images.load(path)
    px = np.empty(96 * 96 * 4, dtype=np.float32)
    out.pixels.foreach_get(px)
    img = px.reshape(96, 96, 4)
    alpha = img[..., 3] > 0.99
    lum = (img[..., :3] @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32))[alpha]
    return {"sphere_lit_p95": float(np.percentile(lum, 95)), "sphere_shadow_p5": float(np.percentile(lum, 5)),
            "lit_shadow_ratio": float(np.percentile(lum, 95) / max(np.percentile(lum, 5), 1e-6))}


files = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
for f in files:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    try:
        img = setup_world(os.path.abspath(f))
        rgb, info = stats(img)
        info["file"] = os.path.basename(f)
        info["blender"] = bpy.app.version_string
        info.update(render_probe())
        print("LFCHECK " + json.dumps(info))
    except Exception as e:  # report, keep checking the other files
        print("LFCHECK " + json.dumps({"file": os.path.basename(f), "error": str(e)}))
