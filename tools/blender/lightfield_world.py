"""LightField → Blender: usa um HDRI (EXR/HDR) como Environment Texture do World.

Uso dentro do Blender (Scripting › Open › Run Script), editando HDRI abaixo, ou pela linha de comando:
  blender --background --python lightfield_world.py -- "C:/caminho/LightField_..._HDR.exr" [rotacao_graus] [forca]

O EXR/HDR do LightField é linear (Rec.709/sRGB primários): o Color Space fica "Linear Rec.709"
(nome antigo: "Linear"). Nunca use "sRGB" num HDRI linear.
O centro da imagem é o azimute 0° (a direção encarada ao iniciar a captura). Gire com o 2º argumento.
"""
import math
import sys

import bpy

HDRI = ""          # preencha ao rodar pela interface do Blender
ROTATION_DEG = 0.0
STRENGTH = 1.0


def linear_colorspace_name():
    names = {item.name for item in bpy.types.ColorManagedInputColorspaceSettings.bl_rna.properties["name"].enum_items}
    for candidate in ("Linear Rec.709", "Linear", "Linear BT.709"):
        if candidate in names:
            return candidate
    return None


def setup_world(path, rotation_deg=0.0, strength=1.0):
    img = bpy.data.images.load(path, check_existing=True)
    cs = linear_colorspace_name()
    if cs:
        img.colorspace_settings.name = cs
    world = bpy.context.scene.world or bpy.data.worlds.new("World")
    bpy.context.scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    coord = nt.nodes.new("ShaderNodeTexCoord")
    mapping = nt.nodes.new("ShaderNodeMapping")
    env = nt.nodes.new("ShaderNodeTexEnvironment")
    bg = nt.nodes.new("ShaderNodeBackground")
    out = nt.nodes.new("ShaderNodeOutputWorld")
    env.image = img
    env.interpolation = "Cubic"
    mapping.inputs["Rotation"].default_value[2] = math.radians(rotation_deg)
    bg.inputs["Strength"].default_value = strength
    nt.links.new(coord.outputs["Generated"], mapping.inputs["Vector"])
    nt.links.new(mapping.outputs["Vector"], env.inputs["Vector"])
    nt.links.new(env.outputs["Color"], bg.inputs["Color"])
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])
    for i, n in enumerate((coord, mapping, env, bg, out)):
        n.location = (i * 260 - 600, 0)
    return img


if __name__ == "__main__":
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    path = argv[0] if argv else HDRI
    if not path:
        raise SystemExit("Informe o caminho do HDRI (variável HDRI ou argumento após --).")
    img = setup_world(path, float(argv[1]) if len(argv) > 1 else ROTATION_DEG, float(argv[2]) if len(argv) > 2 else STRENGTH)
    print(f"LightField: World configurado com {img.name} ({img.size[0]}x{img.size[1]}, float={img.is_float}, espaço={img.colorspace_settings.name})")
