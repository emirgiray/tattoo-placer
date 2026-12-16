# SPDX-License-Identifier: GPL-3.0-or-later
bl_info = {
    "name": "Tattoo Placer",
    "author": "emirgiray",
    "version": (2, 8, 0),
    "blender": (5, 0, 0),
    "location": "3D View > Sidebar (N) > Tattoo",
    "description": "Place images on a body as tattoos that follow the skin",
    "category": "Object",
    "doc_url": "https://github.com/emirgiray/tattoo-placer",
    "tracker_url": "https://github.com/emirgiray/tattoo-placer/issues",
}

import os
import bpy
import numpy as np
from bpy.app.handlers import persistent
from bpy.props import BoolProperty, EnumProperty, PointerProperty, StringProperty
from bpy_extras import view3d_utils
from bpy_extras.io_utils import ImportHelper
from mathutils import Matrix, Quaternion, Vector
from mathutils.interpolate import poly_3d_calc

WRAP = "Tattoo Wrap v2"
INK = "Tattoo Ink v2"
MAT = "tattoo mask v2"
MOD = "Tattoo Wrap"
COLL = "Tattoos v2"
STEPS = 32


# ---------------------------------------------------------------- node helpers
class Builder:
    def __init__(self, tree):
        self.t = tree
        self.x = 0

    def node(self, kind, **props):
        n = self.t.nodes.new(kind)
        for k, v in props.items():
            setattr(n, k, v)
        self.x += 190
        n.location = (self.x, 0)
        return n

    def put(self, socket, value):
        if isinstance(value, bpy.types.NodeSocket):
            self.t.links.new(value, socket)
        elif value is not None:
            socket.default_value = value

    def math(self, op, a, b=None, c=None, clamp=False):
        n = self.node("ShaderNodeMath", operation=op, use_clamp=clamp)
        for s, v in zip(n.inputs, (a, b, c)):
            self.put(s, v)
        return n.outputs[0]

    def vec(self, op, a, b=None, scale=None):
        n = self.node("ShaderNodeVectorMath", operation=op)
        self.put(n.inputs[0], a)
        self.put(n.inputs[1], b)
        if scale is not None:
            self.put(n.inputs["Scale"], scale)
        return n.outputs["Value" if op in {"LENGTH", "DOT_PRODUCT", "DISTANCE"} else "Vector"]


def add_socket(tree, name, kind, out=False, default=None, lo=None, hi=None, subtype=None, tip=""):
    s = tree.interface.new_socket(name, in_out="OUTPUT" if out else "INPUT", socket_type=kind)
    if subtype:
        s.subtype = subtype
    if lo is not None:
        s.min_value = lo
    if hi is not None:
        s.max_value = hi
    if default is not None:
        s.default_value = default
    s.description = tip
    return s


# --------------------------------------------------------------- geometry nodes
def wrap_group():
    """Walk every vertex of the plane along the skin, starting at the object's origin.

    Each vertex travels its own flat distance over the surface in small steps, so the
    result always lies on the body: there is no projection ray that can miss it.
    """
    tree = bpy.data.node_groups.get(WRAP)
    if tree:
        return tree
    tree = bpy.data.node_groups.new(WRAP, "GeometryNodeTree")
    tree.is_modifier = True
    add_socket(tree, "Geometry", "NodeSocketGeometry", out=True)
    add_socket(tree, "Geometry", "NodeSocketGeometry")
    add_socket(tree, "Body", "NodeSocketObject", tip="Mesh that receives the tattoo")
    add_socket(tree, "Size", "NodeSocketFloat", default=1.0, lo=0.001, hi=100.0)
    add_socket(tree, "Rotation", "NodeSocketFloat", default=0.0, subtype="ANGLE")
    add_socket(tree, "Detail", "NodeSocketInt", default=6, lo=0, hi=8, tip="Subdivision level of the plane")
    add_socket(tree, "Smoothing", "NodeSocketInt", default=4, lo=0, hi=50, tip="Evens out pinching in folds")
    add_socket(tree, "Offset", "NodeSocketFloat", default=0.003, lo=0.0, hi=1.0, subtype="DISTANCE",
               tip="Distance above the skin")
    add_socket(tree, "Material", "NodeSocketMaterial")

    b = Builder(tree)
    inp = b.node("NodeGroupInput").outputs
    body = b.node("GeometryNodeObjectInfo", transform_space="ORIGINAL")
    b.put(body.inputs["Object"], inp["Body"])
    rel = b.node("GeometryNodeObjectInfo", transform_space="RELATIVE")
    b.put(rel.inputs["Object"], inp["Body"])
    to_self = rel.outputs["Transform"]
    inv = b.node("FunctionNodeInvertMatrix")
    b.put(inv.inputs[0], to_self)
    to_body = inv.outputs[0]
    skin = body.outputs["Geometry"]

    # Smooth vertex normals, also when the body is shaded flat.
    normal = b.node("GeometryNodeInputNormal").outputs["Normal"]
    smooth = b.node("GeometryNodeFieldOnDomain", domain="POINT", data_type="FLOAT_VECTOR")
    b.put(smooth.inputs[0], normal)
    position = b.node("GeometryNodeInputPosition").outputs[0]

    def sample(value, at):
        n = b.node("GeometryNodeSampleNearestSurface", data_type="FLOAT_VECTOR")
        b.put(n.inputs["Mesh"], skin)
        b.put(n.inputs["Value"], value)
        b.put(n.inputs["Sample Position"], at)
        return n.outputs["Value"]

    def direction(v):
        n = b.node("FunctionNodeTransformDirection")
        b.put(n.inputs["Direction"], v)
        b.put(n.inputs["Transform"], to_body)
        return n.outputs[0]

    # Anchor point and tangent frame on the skin, in the body's own space.
    origin = b.node("FunctionNodeTransformPoint")
    origin.inputs["Vector"].default_value = (0, 0, 0)
    b.put(origin.inputs["Transform"], to_body)
    start = sample(position, origin.outputs[0])
    n0 = b.vec("NORMALIZE", sample(smooth.outputs[0], origin.outputs[0]))
    up_raw = direction((0.0, 1.0, 0.0))
    unit = b.vec("LENGTH", up_raw)
    up = b.vec("NORMALIZE", b.vec("SUBTRACT", up_raw, b.vec("SCALE", n0, scale=b.vec("DOT_PRODUCT", up_raw, n0))))
    right = b.vec("CROSS_PRODUCT", up, n0)

    sub = b.node("GeometryNodeSubdivideMesh")
    b.put(sub.inputs["Mesh"], inp["Geometry"])
    b.put(sub.inputs["Level"], inp["Detail"])

    rot = b.node("ShaderNodeVectorRotate", rotation_type="Z_AXIS")
    b.put(rot.inputs["Vector"], position)
    b.put(rot.inputs["Angle"], inp["Rotation"])
    flat = b.node("ShaderNodeSeparateXYZ")
    b.put(flat.inputs[0], rot.outputs[0])
    path = b.vec("ADD", b.vec("SCALE", right, scale=flat.outputs["X"]), b.vec("SCALE", up, scale=flat.outputs["Y"]))
    scale = b.math("MULTIPLY", inp["Size"], unit)
    step = b.math("DIVIDE", b.math("MULTIPLY", b.vec("LENGTH", path), scale), float(STEPS))

    def store(geo, name, kind, value):
        n = b.node("GeometryNodeStoreNamedAttribute", data_type=kind, domain="POINT")
        b.put(n.inputs["Geometry"], geo)
        b.put(n.inputs["Name"], name)
        b.put(n.inputs["Value"], value)
        return n.outputs["Geometry"]

    def attr(name, kind):
        n = b.node("GeometryNodeInputNamedAttribute", data_type=kind)
        b.put(n.inputs["Name"], name)
        return n.outputs["Attribute"]

    def move(geo, pos=None, offset=None):
        n = b.node("GeometryNodeSetPosition")
        b.put(n.inputs["Geometry"], geo)
        b.put(n.inputs["Position"], pos)
        b.put(n.inputs["Offset"], offset)
        return n.outputs["Geometry"]

    geo = store(sub.outputs[0], "_tp_step", "FLOAT", step)
    geo = store(geo, "_tp_dir", "FLOAT_VECTOR", b.vec("NORMALIZE", path))
    geo = store(geo, "_tp_off", "FLOAT", 0.0)
    geo = move(geo, pos=start)

    rin = b.node("GeometryNodeRepeatInput")
    rout = b.node("GeometryNodeRepeatOutput")
    rin.pair_with_output(rout)
    rin.inputs["Iterations"].default_value = STEPS
    b.put(rin.inputs["Geometry"], geo)

    d, h = attr("_tp_dir", "FLOAT_VECTOR"), attr("_tp_step", "FLOAT")
    geo = move(rin.outputs["Geometry"], offset=b.vec("SCALE", d, scale=h))
    n = b.vec("NORMALIZE", sample(smooth.outputs[0], position))
    # Leaving an open border pulls the point back sideways instead of along the normal.
    pull = b.vec("SUBTRACT", sample(position, position), position)
    side = b.vec("LENGTH", b.vec("SUBTRACT", pull, b.vec("SCALE", n, scale=b.vec("DOT_PRODUCT", pull, n))))
    left = b.math("GREATER_THAN", side, b.math("MAXIMUM", b.math("MULTIPLY", h, 0.7), 1e-6))
    geo = store(geo, "_tp_off", "FLOAT", b.math("MAXIMUM", attr("_tp_off", "FLOAT"), left))
    turned = b.vec("SUBTRACT", d, b.vec("SCALE", n, scale=b.vec("DOT_PRODUCT", d, n)))
    geo = store(geo, "_tp_dir", "FLOAT_VECTOR", b.vec("NORMALIZE", turned))
    geo = move(geo, pos=sample(position, position))
    b.put(rout.inputs["Geometry"], geo)
    geo = rout.outputs["Geometry"]

    # Only an open border (neck, wrist cut...) removes faces; a closed body never does.
    cut = b.node("GeometryNodeDeleteGeometry", domain="FACE")
    b.put(cut.inputs["Geometry"], geo)
    b.put(cut.inputs["Selection"], b.math("GREATER_THAN", attr("_tp_off", "FLOAT"), 0.5))

    blur = b.node("GeometryNodeBlurAttribute", data_type="FLOAT_VECTOR")
    b.put(blur.inputs["Value"], position)
    b.put(blur.inputs["Iterations"], inp["Smoothing"])
    geo = move(cut.outputs[0], pos=blur.outputs[0])
    geo = move(geo, pos=sample(position, position))
    geo = move(geo, offset=b.vec("SCALE", b.vec("NORMALIZE", sample(smooth.outputs[0], position)), scale=inp["Offset"]))

    clean = b.node("GeometryNodeRemoveAttribute", pattern_mode="WILDCARD") \
        if "pattern_mode" in bpy.types.GeometryNodeRemoveAttribute.bl_rna.properties else b.node("GeometryNodeRemoveAttribute")
    if "Pattern Mode" in clean.inputs:
        clean.inputs["Pattern Mode"].default_value = "Wildcard"
    b.put(clean.inputs["Geometry"], geo)
    b.put(clean.inputs["Name"], "_tp_*")

    back = b.node("GeometryNodeTransform")
    for s in back.inputs:
        if s.name == "Mode":
            s.default_value = "Matrix"
    if hasattr(back, "mode"):
        back.mode = "MATRIX"
    b.put(back.inputs["Geometry"], clean.outputs[0])
    b.put(back.inputs["Transform"], to_self)
    shade = b.node("GeometryNodeSetShadeSmooth")
    b.put(shade.inputs["Geometry"], back.outputs[0])
    mat = b.node("GeometryNodeSetMaterial")
    b.put(mat.inputs["Geometry"], shade.outputs[0])
    b.put(mat.inputs["Material"], inp["Material"])
    b.put(b.node("NodeGroupOutput").inputs["Geometry"], mat.outputs[0])
    return tree


# -------------------------------------------------------------------- material
def ink_group():
    tree = bpy.data.node_groups.get(INK)
    if tree:
        return tree
    tree = bpy.data.node_groups.new(INK, "ShaderNodeTree")
    add_socket(tree, "Color", "NodeSocketColor", out=True)
    add_socket(tree, "Alpha", "NodeSocketFloat", out=True)
    add_socket(tree, "Image Color", "NodeSocketColor")
    add_socket(tree, "Image Alpha", "NodeSocketFloat", default=1.0)
    add_socket(tree, "Background Ramp", "NodeSocketFloat", default=0.0, tip="White = background, black = ink")
    add_socket(tree, "Dark Background", "NodeSocketFloat", default=0.0, lo=0.0, hi=1.0, subtype="FACTOR",
               tip="1 for light artwork on a black background")
    add_socket(tree, "Ink Strength", "NodeSocketFloat", default=2.5, lo=0.0, hi=20.0,
               tip="Makes half-dark areas more solid")
    add_socket(tree, "Opacity", "NodeSocketFloat", default=1.0, lo=0.0, hi=1.0, subtype="FACTOR")
    add_socket(tree, "Image Colors", "NodeSocketFloat", default=0.5, lo=0.0, hi=1.0, subtype="FACTOR",
               tip="1 keeps the image's colors, 0 uses Ink Color")
    add_socket(tree, "Ink Color", "NodeSocketColor", default=(0.01, 0.012, 0.016, 1.0))
    add_socket(tree, "Edge Fade", "NodeSocketFloat", default=0.02, lo=0.0, hi=0.5, subtype="FACTOR",
               tip="Fades the image border")
    b = Builder(tree)
    inp = b.node("NodeGroupInput").outputs
    ramp, dark = inp["Background Ramp"], inp["Dark Background"]
    ink = b.math("ABSOLUTE", b.math("SUBTRACT", b.math("SUBTRACT", 1.0, ramp), dark))
    ink = b.math("MULTIPLY", ink, inp["Ink Strength"], clamp=True)
    uv = b.node("ShaderNodeSeparateXYZ")
    b.put(uv.inputs[0], b.node("ShaderNodeTexCoord").outputs["UV"])
    edge = []
    for axis in ("X", "Y"):
        edge.append(b.math("MINIMUM", uv.outputs[axis], b.math("SUBTRACT", 1.0, uv.outputs[axis])))
    fade = b.math("DIVIDE", b.math("MINIMUM", *edge), b.math("MAXIMUM", inp["Edge Fade"], 1e-5), clamp=True)
    alpha = b.math("MULTIPLY", b.math("MULTIPLY", ink, inp["Image Alpha"]),
                   b.math("MULTIPLY", fade, inp["Opacity"]), clamp=True)
    mix = b.node("ShaderNodeMix", data_type="RGBA")
    b.put(mix.inputs[0], inp["Image Colors"])
    b.put(mix.inputs[6], inp["Ink Color"])
    b.put(mix.inputs[7], inp["Image Color"])
    out = b.node("NodeGroupOutput")
    b.put(out.inputs["Color"], mix.outputs[2])
    b.put(out.inputs["Alpha"], alpha)
    return tree


def make_material(image, ramp_from=None):
    mat = bpy.data.materials.new(MAT)
    if mat.node_tree is None:
        mat.use_nodes = True
    tree = mat.node_tree
    tree.nodes.clear()
    b = Builder(tree)
    tex = b.node("ShaderNodeTexImage", name="Tattoo Image", label="Tattoo Image", extension="CLIP")
    tex.image = image
    ramp = b.node("ShaderNodeValToRGB", name="Background Ramp", label="Background Ramp")
    els = ramp.color_ramp.elements
    els[0].position, els[1].position = 0.1, 0.514
    if ramp_from:
        src = ramp_from.color_ramp
        ramp.color_ramp.interpolation = src.interpolation
        while len(els) < len(src.elements):
            els.new(1.0)
        for e, s in zip(els, src.elements):
            e.position, e.color = s.position, s.color
    b.put(ramp.inputs[0], tex.outputs["Color"])
    ink = b.node("ShaderNodeGroup", name="Tattoo Ink", label="Tattoo Ink", width=200)
    ink.node_tree = ink_group()
    b.put(ink.inputs["Image Color"], tex.outputs["Color"])
    b.put(ink.inputs["Image Alpha"], tex.outputs["Alpha"])
    b.put(ink.inputs["Background Ramp"], ramp.outputs["Color"])
    bsdf = b.node("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = 0.5
    bsdf.inputs["Specular IOR Level"].default_value = 0.2
    b.put(bsdf.inputs["Base Color"], ink.outputs["Color"])
    b.put(bsdf.inputs["Alpha"], ink.outputs["Alpha"])
    out = b.node("ShaderNodeOutputMaterial")
    b.put(out.inputs["Surface"], bsdf.outputs[0])
    for i, n in enumerate((tex, ramp, ink, bsdf, out)):
        n.location = (i * 320 - 640, 0)
    return mat


# --------------------------------------------------------------------- objects
def wrap_mod(obj):
    if obj and obj.type == "MESH":
        for m in obj.modifiers:
            if m.type == "NODES" and m.node_group and m.node_group.name.startswith(WRAP):
                return m
    return None


def mod_socket(mod, name):
    for it in mod.node_group.interface.items_tree:
        if it.item_type == "SOCKET" and it.in_out == "INPUT" and it.name == name:
            return it.identifier
    raise KeyError(name)


def get_input(mod, name):
    key = mod_socket(mod, name)
    if hasattr(mod, "properties"):
        return getattr(mod.properties.inputs, key).value
    return mod[key]


def set_input(mod, name, value):
    key = mod_socket(mod, name)
    if hasattr(mod, "properties"):
        getattr(mod.properties.inputs, key).value = value
    else:
        mod[key] = value


def draw_input(layout, mod, name):
    key = mod_socket(mod, name)
    if hasattr(mod, "properties"):
        layout.prop(getattr(mod.properties.inputs, key), "value", text=name)
    else:
        layout.prop(mod, f'["{key}"]', text=name)


def setup(obj, body, mat):
    obj.modifiers.clear()
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    mod = obj.modifiers.new(MOD, "NODES")
    mod.node_group = wrap_group()
    set_input(mod, "Body", body)
    set_input(mod, "Material", mat)
    level, faces = 6, max(1, len(obj.data.polygons))
    while level > 1 and faces * 4 ** level > 10000:
        level -= 1
    set_input(mod, "Detail", level)
    # Stagger heights so overlapping tattoos don't flicker.
    others = sum(1 for o in bpy.data.objects if o is not obj and wrap_mod(o))
    set_input(mod, "Offset", 0.003 + 0.0004 * (others % 10))
    obj.update_tag()
    return mod


def tattoo_collection(scene):
    coll = bpy.data.collections.get(COLL) or bpy.data.collections.new(COLL)
    if coll.name not in {c.name for c in scene.collection.children_recursive}:
        scene.collection.children.link(coll)
    return coll


def new_tattoo(context, image, body):
    w, h = (image.size if image.size[0] else (1, 1))
    x, y = 0.5 * w / max(w, h), 0.5 * h / max(w, h)
    name = "Tattoo " + os.path.splitext(image.name)[0][:30]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata([(-x, -y, 0), (x, -y, 0), (x, y, 0), (-x, y, 0)], [], [(0, 1, 2, 3)])
    mesh.uv_layers.new(name="UVMap").data.foreach_set("uv", (0, 0, 1, 0, 1, 1, 0, 1))
    obj = bpy.data.objects.new(name, mesh)
    tattoo_collection(context.scene).objects.link(obj)
    setup(obj, body, make_material(image))
    size = max(body.dimensions) * 0.1
    obj.scale = (size, size, size)
    return obj


def make_active(context, obj):
    for o in context.selected_objects:
        o.select_set(False)
    obj.select_set(True)
    context.view_layer.objects.active = obj


def find_body(context):
    body = context.scene.tattoo_body
    if body and body.name in context.scene.objects:
        return body
    return None


def find_source(mat):
    """Image and color ramp of an older decal material."""
    if not mat or not mat.node_tree:
        return None, None
    nodes = mat.node_tree.nodes
    image = next((n.image for n in nodes if n.type == "TEX_IMAGE" and n.image), None)
    return image, next((n for n in nodes if n.type == "VALTORGB"), None)


def convert(context, old, body):
    image, ramp = find_source(old.active_material)
    if not image:
        return None
    obj = old.copy()
    obj.data = old.data.copy()
    obj.animation_data_clear()
    obj.name = "Tattoo " + old.name
    tattoo_collection(context.scene).objects.link(obj)
    # The old decal was projected along Z: start from the spot it pointed at.
    world = old.matrix_world.copy()
    inv = body.matrix_world.inverted()
    here = inv @ world.translation
    axis = (inv.to_3x3() @ world.to_3x3().col[2]).normalized()
    hits = [r[1] for r in (body.ray_cast(here, axis), body.ray_cast(here, -axis)) if r[0]]
    if hits:
        world.translation = body.matrix_world @ min(hits, key=lambda p: (p - here).length)
    obj.parent = None
    obj.matrix_world = world
    setup(obj, body, make_material(image, ramp))
    old.hide_set(True)
    old.hide_render = True
    return obj


# ------------------------------------------------------------------- operators
def ramp(x, low, high):
    x = min(max((x - low) / (high - low), 0.0), 1.0)
    return x * x * (3 - 2 * x)


class Limbs:
    """Finds which way the arm, leg or torso runs at a point of the body."""

    def __init__(self, body):
        mesh = body.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
        count = len(mesh.vertices)
        co = np.empty(count * 3, np.float32)
        no = np.empty(count * 3, np.float32)
        mesh.vertices.foreach_get("co", co)
        mesh.vertex_normals.foreach_get("vector", no)
        mw = np.array(body.matrix_world)
        self.co = co.reshape(-1, 3) @ mw[:3, :3].T + mw[:3, 3]
        no = no.reshape(-1, 3) @ np.linalg.inv(mw[:3, :3])
        self.no = no / np.maximum(np.linalg.norm(no, axis=1, keepdims=True), 1e-9)
        self.size = float(np.ptp(self.co, axis=0).max())

    def axis(self, point, z):
        """Direction along the limb, and how clear it is (0 on flat or ball shaped areas)."""
        # A single muscle looks like a limb up close, so a wider look has to agree.
        axis, clear = self.fit(point, z, self.size * 0.06)
        if not axis:
            return None, 0.0
        wide = 0.0
        for radius in (0.15, 0.2):
            other, sure = self.fit(point, z, self.size * radius)
            if other:
                wide = max(wide, sure * ramp(abs(axis.dot(other)), 0.7, 0.9))
        return axis, ramp(min(clear, wide), 0.25, 0.5)

    def fit(self, point, z, radius):
        gap = self.co - np.array(point, np.float32)
        near = np.einsum("ij,ij->i", gap, gap) < radius ** 2
        no = self.no[near]
        no = no[no @ np.array(z) > 0.0]  # this side only, not the torso next to the arm
        if len(no) < 12:
            return None, 0.0
        u = z.orthogonal().normalized()
        v = z.cross(u)
        # Normals fan out around a limb and stay constant along it.
        flat = np.stack((no @ np.array(u), no @ np.array(v)), axis=1)
        values, vectors = np.linalg.eigh(flat.T @ flat / len(no))
        clear = 1.0 - values[0] / max(values[1], 1e-9)
        clear = min(max((clear - 0.25) / 0.35, 0.0), 1.0)
        return (u * float(vectors[0, 0]) + v * float(vectors[1, 0])).normalized(), clear


class Slide:
    """One tattoo being moved. Keeps its surface normal and its visible 'up' on the skin."""

    def __init__(self, obj, limbs):
        self.obj = obj
        self.mod = wrap_mod(obj)
        self.body = get_input(self.mod, "Body")
        self.limbs = limbs
        self.matrix = obj.matrix_world.copy()
        self.start_rot = get_input(self.mod, "Rotation")
        self.scale = self.matrix.to_scale()
        self.shift = Vector((0, 0))
        mw = self.body.matrix_world
        ok, loc, _, face = closest_skin(self.body, mw.inverted() @ self.matrix.translation)
        self.point = mw @ loc
        self.z = skin_normal(self.body, loc, face)
        # Same frame the wrap nodes use, so grabbing a tattoo never makes it jump.
        axes = self.matrix.to_3x3().normalized()
        self.y = flatten(axes.col[1], self.z) or flatten(axes.col[0], self.z)
        self.heading = None
        # The tattoo's own angle survives aligned moves, so align can return to it off the limbs.
        # Rotating the tattoo by hand makes the new angle its own.
        self.own = self.y.copy()
        if "tattoo_up" in obj and "tattoo_left" in obj:
            turned = Quaternion(obj["tattoo_left"]).rotation_difference(self.matrix.to_quaternion())
            if min(turned.angle, 2 * np.pi - turned.angle) < 0.01:
                self.own = Vector(obj["tattoo_up"])

    def remember(self):
        self.obj["tattoo_up"] = self.own[:]
        self.obj["tattoo_left"] = self.obj.matrix_world.to_quaternion()[:]

    def move(self, point, z, ray, align):
        self.point, self.z = point, z
        if align:
            self.follow_limb()
            return
        # Keep pointing the same way on screen.
        if self.heading is None:
            self.heading = flatten(self.y, ray) or self.y.copy()
        facing = min(ray.dot(z), -0.2)
        self.y = flatten(self.heading - ray * (self.heading.dot(z) / facing), z) or self.y

    def follow_limb(self):
        """Run along the limb. Where there is no clear direction, use the tattoo's own angle."""
        own = flatten(self.own, self.z) or flatten(self.y, self.z) or self.y
        axis, clear = self.limbs.axis(self.point, self.z)
        if axis:
            if axis.dot(own) < 0:
                axis = -axis
            own = flatten(own * (1 - clear) + axis * clear, self.z) or own
        self.y = own

    def apply(self):
        rot = Matrix((self.y.cross(self.z), self.y, self.z)).transposed().to_quaternion()
        self.obj.matrix_world = Matrix.LocRotScale(self.point, rot, self.scale)

    def restore(self):
        self.obj.matrix_world = self.matrix
        set_input(self.mod, "Rotation", self.start_rot)
        self.obj.update_tag()


def make_slides(objects):
    limbs = {}
    slides = []
    for obj in objects:
        body = get_input(wrap_mod(obj), "Body")
        if body:
            if body not in limbs:
                limbs[body] = Limbs(body)
            slides.append(Slide(obj, limbs[body]))
    return slides


def flatten(v, normal):
    """Unit vector of v within the plane of normal, or None if v is parallel to normal."""
    v = v - normal * v.dot(normal)
    return v.normalized() if v.length > 1e-3 else None


def closest_skin(body, loc):
    """Nearest skin point, without making Blender recalculate every tattoo first."""
    graph = bpy.context.view_layer.depsgraph
    if graph:
        try:
            return body.evaluated_get(graph).closest_point_on_mesh(loc)
        except RuntimeError:
            pass  # not calculated yet
    return body.closest_point_on_mesh(loc)


def skin_ray(body, start, direction):
    graph = bpy.context.view_layer.depsgraph
    if graph:
        try:
            return body.evaluated_get(graph).ray_cast(start, direction)
        except RuntimeError:
            pass
    return body.ray_cast(start, direction)


def skin_normal(body, loc, face):
    """Smooth world-space normal, also on flat shaded bodies."""
    mesh = body.data
    verts = [mesh.vertices[i] for i in mesh.polygons[face].vertices]
    weights = poly_3d_calc([v.co for v in verts], loc)
    nor = sum((v.normal * w for v, w in zip(verts, weights)), Vector())
    return (body.matrix_world.to_3x3().inverted().transposed() @ nor).normalized()


class SlideOperator:
    is_new = False

    def begin(self, context, event, objects, from_mouse):
        if any(not get_input(wrap_mod(o), "Body") for o in objects):
            self.report({"ERROR"}, "This tattoo has no body set")
            return {"CANCELLED"}
        # Mirrored partners follow by themselves, so move only one of each group.
        leads, led = [], []
        for obj in sorted(objects, key=lambda o: (o != context.object, "tattoo_mirror_of" in o)):
            if obj not in led:
                leads.append(obj)
                group = [obj]
                for member in group:
                    group += [o for _, o in partners(member) if o not in group]
                led += group
        self.items = make_slides(leads)
        self.start_align = context.scene.tattoo_align
        self.view = None
        found = self.view_under(context, event)
        if from_mouse and found:
            region, rv3d, co = found
            for it in self.items:
                spot = view3d_utils.location_3d_to_region_2d(region, rv3d, it.point)
                if spot:
                    it.shift = spot - Vector(co)
        context.window_manager.modal_handler_add(self)
        self.status(context)
        return {"RUNNING_MODAL"}

    def status(self, context):
        state = "ON" if context.scene.tattoo_align else "OFF"
        context.workspace.status_text_set(
            f"Click: place   |   Wheel: size   |   Shift+Wheel: rotate   |   A: align to body ({state})"
            "   |   Middle mouse: orbit   |   Right click / Esc: cancel")

    def end(self, context):
        context.workspace.status_text_set(None)

    def view_under(self, context, event):
        for area in context.window.screen.areas:
            if area.type != "VIEW_3D":
                continue
            for region in area.regions:
                if region.type == "WINDOW":
                    x, y = event.mouse_x - region.x, event.mouse_y - region.y
                    if 0 <= x < region.width and 0 <= y < region.height:
                        return region, area.spaces.active.region_3d, (x, y)
        return None

    def follow(self, context, event):
        found = self.view_under(context, event)
        if not found:
            return
        region, rv3d, co = found
        turn = rv3d.view_rotation.copy()
        if self.view and self.view.rotation_difference(turn).angle > 1e-4:
            for it in self.items:  # orbited: what is on screen now is the new reference
                it.heading = None
        self.view = turn
        for it in self.items:
            spot = Vector(co) + it.shift
            ray = view3d_utils.region_2d_to_vector_3d(region, rv3d, spot)
            origin = view3d_utils.region_2d_to_origin_3d(region, rv3d, spot)
            mw = it.body.matrix_world
            inv = mw.inverted()
            body = it.body.evaluated_get(context.evaluated_depsgraph_get())
            ok, loc, _, face = body.ray_cast(inv @ origin, (inv.to_3x3() @ ray).normalized())
            if not ok:
                continue
            z = skin_normal(body, loc, face)
            if self.is_new:
                # A fresh tattoo starts upright on screen.
                it.y = flatten(turn @ Vector((0, 1, 0)), it.z) or it.y
                it.heading = turn @ Vector((0, 1, 0))
                it.move(mw @ loc, z, ray.normalized(), False)
                it.own = it.y.copy()
                if context.scene.tattoo_align:
                    it.follow_limb()
            else:
                it.move(mw @ loc, z, ray.normalized(), context.scene.tattoo_align)
            it.apply()

    def modal(self, context, event):
        if event.type == "MOUSEMOVE":
            self.follow(context, event)
        elif event.type in {"WHEELUPMOUSE", "WHEELDOWNMOUSE"} and not event.ctrl:
            sign = 1 if event.type == "WHEELUPMOUSE" else -1
            for it in self.items:
                if event.shift:
                    set_input(it.mod, "Rotation", get_input(it.mod, "Rotation") + sign * 0.0872665)
                    it.obj.update_tag()
                else:
                    it.scale = it.scale * 1.06 ** sign
                    it.apply()
        elif event.type == "A" and event.value == "PRESS":
            context.scene.tattoo_align = not context.scene.tattoo_align
            for it in self.items:
                it.heading = None  # hold the angle it has right now
            self.status(context)
        elif event.type in {"LEFTMOUSE", "RET", "NUMPAD_ENTER"} and event.value == "PRESS":
            for it in self.items:
                it.remember()
                if any(True for _ in partners(it.obj)):
                    context.view_layer.update()
                    sync_mirrors(it.obj)
            self.end(context)
            return {"FINISHED"}
        elif event.type in {"RIGHTMOUSE", "ESC"} and event.value == "PRESS":
            context.scene.tattoo_align = self.start_align
            self.end(context)
            for it in self.items:
                if self.is_new:
                    bpy.data.objects.remove(it.obj)
                else:
                    it.restore()
            return {"CANCELLED"}
        else:
            return {"PASS_THROUGH"}
        return {"RUNNING_MODAL"}


class TATTOO_OT_place(SlideOperator, bpy.types.Operator):
    """Slide the tattoo over the body. Click: place, Wheel: size, Shift+Wheel: rotate, Right click: cancel"""
    bl_idname = "tattoo.place"
    bl_label = "Move on Body"
    bl_options = {"REGISTER", "UNDO"}

    is_new: BoolProperty(default=False, options={"HIDDEN", "SKIP_SAVE"})

    @classmethod
    def poll(cls, context):
        return context.mode == "OBJECT" and wrap_mod(context.object)

    def invoke(self, context, event):
        return self.begin(context, event, [context.object], from_mouse=False)


class TATTOO_OT_grab(SlideOperator, bpy.types.Operator):
    """Slide the selected tattoos over the skin. Other objects keep Blender's normal G"""
    bl_idname = "tattoo.grab"
    bl_label = "Move Tattoo"
    bl_options = {"REGISTER", "UNDO"}

    @classmethod
    def poll(cls, context):
        # When this fails, the key falls through to Blender's own Move.
        picked = context.selected_objects
        return (context.mode == "OBJECT" and context.object in picked
                and all(wrap_mod(o) for o in picked))

    def invoke(self, context, event):
        return self.begin(context, event, list(context.selected_objects), from_mouse=True)


AXES = [("X", "X", ""), ("Y", "Y", ""), ("Z", "Z", "")]


def flip_art(obj, x, y):
    """Mirror the plane itself, so cropped images and the skin wrap keep working."""
    if obj.data.users > 1:
        obj.data = obj.data.copy()
    mesh = obj.data
    co = np.empty(len(mesh.vertices) * 3, np.float32)
    mesh.vertices.foreach_get("co", co)
    co = co.reshape(-1, 3) * np.array((-1 if x else 1, -1 if y else 1, 1), np.float32)
    mesh.vertices.foreach_set("co", co.ravel())
    if x != y:
        mesh.flip_normals()
    mesh.update()


def body_axis(body, name):
    """Index of the body's own axis that points most along this world axis."""
    turn = body.matrix_world.to_3x3().normalized()
    row = turn["XYZ".index(name)]
    return max(range(3), key=lambda i: abs(row[i]))


def mirror_point(body, loc, nor, name):
    """Where a point lands on the other side. Everything is in the body's space."""
    i = body_axis(body, name)
    corners = [c[i] for c in body.bound_box]
    low, high = min(corners), max(corners)
    middle = (low + high) / 2
    if name == "X" and abs(middle) < (high - low) * 0.1:
        middle = 0.0  # characters are modelled around their origin
    elif name == "Y":
        # Front to back of the same arm, leg or torso, not of the whole body.
        size = max(body.dimensions) / max(body.matrix_world.to_scale())
        hit, far, _, _ = skin_ray(body, loc - nor * size * 1e-3, -nor)
        if hit:
            middle = (loc[i] + far[i]) / 2
    out = loc.copy()
    out[i] = 2 * middle - loc[i]
    return out, i


def flip_state(obj, name):
    return bool(obj.get("tattoo_flip_" + name, False))


def alive(obj):
    """Deleted objects can linger in the file while another one still points at them."""
    return obj is not None and any(obj.name in s.objects for s in bpy.data.scenes)


def mirror_pair(obj, name):
    """(original, copy) if obj is either half of a mirrored pair on this axis, else None."""
    copy = obj.get("tattoo_mirror_" + name)
    if alive(copy) and copy.get("tattoo_mirror_of") == obj:
        return obj, copy
    source = obj.get("tattoo_mirror_of")
    if alive(source) and source.get("tattoo_mirror_" + name) == obj:
        return source, obj
    return None


def link_mirror(source, copy, name):
    for key in [k for k in copy.keys() if k.startswith("tattoo_mirror_")]:
        del copy[key]
    copy["tattoo_mirror_of"] = source
    source["tattoo_mirror_" + name] = copy


def mirror_spot(src, name):
    """Skin point and normal opposite a tattoo, and the body axis to reflect over."""
    body = src.body
    mw = body.matrix_world
    local_n = (mw.to_3x3().transposed() @ src.z).normalized()
    spot, i = mirror_point(body, mw.inverted() @ src.point, local_n, name)
    _, loc, _, face = closest_skin(body, spot)
    return mw @ loc, skin_normal(body, loc, face), i


def match_mirror(source, obj, name):
    """Give obj the mirrored position, angle and size of source."""
    src = Slide(source, None)
    point, z, i = mirror_spot(src, name)
    turn = src.body.matrix_world.to_3x3()
    inv = turn.inverted()

    def reflect(v):
        v = inv @ v
        v[i] = -v[i]
        return (turn @ v).normalized()

    it = Slide(obj, None)
    it.point, it.z, it.scale = point, z, src.scale
    it.y = flatten(reflect(src.y), z) or flatten(reflect(src.z), z) or z.orthogonal().normalized()
    it.own = reflect(src.own)
    it.apply()
    it.remember()
    set_input(it.mod, "Size", get_input(src.mod, "Size"))
    set_input(it.mod, "Rotation", -src.start_rot)
    obj.update_tag()


def placement(obj):
    mod = wrap_mod(obj)
    return [v for row in obj.matrix_world for v in row] + [get_input(mod, "Size"), get_input(mod, "Rotation")]


def changed(obj):
    """Moved, turned or resized since the pair was last in step."""
    seen = obj.get("tattoo_seen")
    if seen is None:
        obj["tattoo_seen"] = placement(obj)
        return False
    return max(abs(a - b) for a, b in zip(seen, placement(obj))) > 1e-4


def partners(obj):
    for name in "XYZ":
        pair = mirror_pair(obj, name)
        if pair:
            yield name, pair[1] if pair[0] == obj else pair[0]


def sync_mirrors(lead):
    """Bring every tattoo mirrored from or to this one back in step with it."""
    lead["tattoo_seen"] = placement(lead)
    done, queue = [lead], [lead]
    while queue:
        obj = queue.pop()
        for name, other in partners(obj):
            if other not in done and wrap_mod(other):
                match_mirror(obj, other, name)
                other["tattoo_seen"] = placement(other)
                done.append(other)
                queue.append(other)
    return done


@persistent
def follow_mirrors(scene, depsgraph):
    """Runs after every change, so it also covers R, S, the gizmos and the sliders."""
    moved = []
    for update in depsgraph.updates:
        if isinstance(update.id, bpy.types.Object):
            obj = update.id.original
            if (obj not in moved and any(k.startswith("tattoo_mirror_") for k in obj.keys())
                    and wrap_mod(obj) and get_input(wrap_mod(obj), "Body")
                    and any(True for _ in partners(obj)) and changed(obj)):
                moved.append(obj)
    # If both halves were changed together, the active one leads.
    active = bpy.context.view_layer.objects.active if bpy.context.view_layer else None
    moved.sort(key=lambda o: (o != active, "tattoo_mirror_of" in o))
    done = []
    for obj in moved:
        if obj not in done:
            done += sync_mirrors(obj)


def mirror_tattoo(context, old, name):
    """Add a mirrored copy on the other side of the body, or adopt the one already there."""
    body = get_input(wrap_mod(old), "Body")
    point = mirror_spot(Slide(old, None), name)[0]
    reach = max(body.dimensions) * 0.002
    for o in bpy.data.objects:
        if (o is not old and wrap_mod(o) and o.active_material == old.active_material
                and o.name in context.view_layer.objects and not mirror_pair(o, name)
                and (Slide(o, None).point - point).length < reach):
            # The numbered name ("Bat.001") is the copy.
            source, copy = sorted((old, o), key=lambda x: (len(x.name), x.name))
            link_mirror(source, copy, name)
            sync_mirrors(source)
            return
    obj = old.copy()
    obj.data = old.data.copy()
    for coll in old.users_collection:
        coll.objects.link(obj)
    obj.parent = old.parent
    flip_art(obj, True, False)
    count = sum(1 for o in bpy.data.objects if wrap_mod(o))
    set_input(wrap_mod(obj), "Offset", 0.003 + 0.0004 * (count % 10))
    link_mirror(old, obj, name)
    obj.select_set(False)
    sync_mirrors(old)


class TATTOO_OT_mirror(bpy.types.Operator):
    bl_idname = "tattoo.mirror"
    bl_label = "Mirror Tattoo"
    bl_options = {"REGISTER", "UNDO"}

    axis: EnumProperty(items=AXES)

    @classmethod
    def description(cls, context, props):
        where = {"X": "left / right side", "Y": "front / back of the same body part", "Z": "top / bottom half"}
        return (f"On: adds a mirrored copy on the other {where[props.axis]} of the body. "
                "Moving, rotating or scaling either one changes both. Off: removes that copy")

    @classmethod
    def poll(cls, context):
        return context.mode == "OBJECT" and any(wrap_mod(o) for o in context.selected_objects)

    def execute(self, context):
        picked = [o for o in context.selected_objects if wrap_mod(o) and get_input(wrap_mod(o), "Body")]
        if not picked:
            self.report({"ERROR"}, "This tattoo has no body set")
            return {"CANCELLED"}
        lead = context.object if context.object in picked else picked[0]
        lead = (mirror_pair(lead, self.axis) or (lead,))[0]
        turn_on = not mirror_pair(lead, self.axis)
        sources = []
        for obj in picked:
            obj = (mirror_pair(obj, self.axis) or (obj,))[0]
            if obj not in sources:
                sources.append(obj)
        for obj in sources:
            pair = mirror_pair(obj, self.axis)
            if turn_on and not pair:
                mirror_tattoo(context, obj, self.axis)
            elif pair and not turn_on:
                del obj["tattoo_mirror_" + self.axis]
                bpy.data.objects.remove(pair[1])
        # Originals stay selected, so pressing the button again takes it back.
        make_active(context, lead)
        for obj in sources:
            obj.select_set(True)
        return {"FINISHED"}


class TATTOO_OT_flip(bpy.types.Operator):
    bl_idname = "tattoo.flip"
    bl_label = "Flip Tattoo"
    bl_options = {"REGISTER", "UNDO"}

    axis: EnumProperty(items=AXES)

    @classmethod
    def description(cls, context, props):
        return {"X": "Flip the artwork left to right", "Y": "Flip the artwork top to bottom",
                "Z": "Turn the artwork upside down (half a turn on the skin)"}[props.axis] + ". Press again to reset"

    @classmethod
    def poll(cls, context):
        return context.mode == "OBJECT" and any(wrap_mod(o) for o in context.selected_objects)

    def execute(self, context):
        picked = [o for o in context.selected_objects if wrap_mod(o)]
        lead = context.object if context.object in picked else picked[0]
        turn_on = not flip_state(lead, self.axis)
        for obj in picked:
            if flip_state(obj, self.axis) != turn_on:
                flip_art(obj, self.axis != "Y", self.axis != "X")
                obj["tattoo_flip_" + self.axis] = turn_on
        return {"FINISHED"}


class TATTOO_OT_add(bpy.types.Operator, ImportHelper):
    """Pick an image and place it on the body"""
    bl_idname = "tattoo.add"
    bl_label = "Add Tattoo from Image"
    bl_options = {"REGISTER", "UNDO"}

    filter_glob: StringProperty(default="*.png;*.jpg;*.jpeg;*.webp;*.tif;*.tiff;*.bmp;*.tga;*.exr", options={"HIDDEN"})

    @classmethod
    def poll(cls, context):
        return context.mode == "OBJECT" and find_body(context)

    def execute(self, context):
        try:
            image = bpy.data.images.load(self.filepath, check_existing=True)
        except RuntimeError as ex:
            self.report({"ERROR"}, str(ex))
            return {"CANCELLED"}
        body = find_body(context)
        obj = new_tattoo(context, image, body)
        obj.location = body.matrix_world @ (sum((Vector(c) for c in body.bound_box), Vector()) / 8)
        make_active(context, obj)
        if not bpy.app.background:
            bpy.ops.tattoo.place("INVOKE_DEFAULT", is_new=True)
        return {"FINISHED"}


class TATTOO_OT_convert(bpy.types.Operator):
    """Make v2 copies of the selected image decals. The originals are kept, hidden"""
    bl_idname = "tattoo.convert"
    bl_label = "Convert Selected Decals"
    bl_options = {"REGISTER", "UNDO"}

    @classmethod
    def poll(cls, context):
        return context.mode == "OBJECT" and find_body(context) and context.selected_objects

    def execute(self, context):
        body = find_body(context)
        made = [convert(context, o, body) for o in list(context.selected_objects)
                if o.type == "MESH" and o is not body and not wrap_mod(o)]
        made = [o for o in made if o]
        if not made:
            self.report({"WARNING"}, "No image decals in the selection")
            return {"CANCELLED"}
        make_active(context, made[0])
        self.report({"INFO"}, f"Converted {len(made)} decal(s)")
        return {"FINISHED"}


class TATTOO_PT_panel(bpy.types.Panel):
    bl_label = "Tattoo Placer"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "Tattoo"

    def draw(self, context):
        layout = self.layout
        layout.prop(context.scene, "tattoo_body", text="Body")
        col = layout.column(align=True)
        col.scale_y = 1.3
        col.operator("tattoo.add", icon="IMAGE_DATA")
        col.operator("tattoo.convert", icon="FILE_REFRESH")
        state = "ON" if context.scene.tattoo_align else "OFF"
        layout.prop(context.scene, "tattoo_align", toggle=True, icon="ORIENTATION_NORMAL",
                    text=f"Align Rotation to Body: {state}")
        mod = wrap_mod(context.object)
        if not mod:
            return
        layout.separator()
        layout.operator("tattoo.place", icon="VIEW_PAN")
        for label, op in (("Mirror", "tattoo.mirror"), ("Flip", "tattoo.flip")):
            split = layout.split(factor=0.25)
            split.label(text=label)
            row = split.row(align=True)
            for axis in "XYZ":
                on = (mirror_pair if op == "tattoo.mirror" else flip_state)(context.object, axis)
                row.operator(op, text=axis, depress=bool(on)).axis = axis
        col = layout.column(align=True)
        for name in ("Size", "Rotation", "Smoothing", "Detail", "Offset"):
            draw_input(col, mod, name)
        mat = context.object.active_material
        nodes = mat.node_tree.nodes if mat and mat.node_tree else {}
        if "Tattoo Image" in nodes:
            layout.template_ID(nodes["Tattoo Image"], "image", open="image.open")
        if "Background Ramp" in nodes:
            layout.label(text="Background removal (black = ink)")
            layout.template_color_ramp(nodes["Background Ramp"], "color_ramp", expand=False)
        if "Tattoo Ink" in nodes:
            col = layout.column(align=True)
            for s in nodes["Tattoo Ink"].inputs:
                if not s.is_linked:
                    col.prop(s, "default_value", text=s.name)


classes = (TATTOO_OT_place, TATTOO_OT_grab, TATTOO_OT_mirror, TATTOO_OT_flip, TATTOO_OT_add, TATTOO_OT_convert, TATTOO_PT_panel)

keymaps = []


def register():
    for c in classes:
        bpy.utils.register_class(c)
    bpy.types.Scene.tattoo_body = PointerProperty(
        name="Body", type=bpy.types.Object, poll=lambda self, o: o.type == "MESH")
    bpy.types.Scene.tattoo_align = BoolProperty(
        name="Align Rotation to Body", default=False,
        description="On: tattoos turn to run along the arm, leg or torso while you move them. "
                    "Off: they keep their current angle. Switching never rotates a tattoo by itself. "
                    "Press A while moving to switch")
    config = bpy.context.window_manager.keyconfigs.addon
    if config:
        km = config.keymaps.new(name="Object Mode", space_type="EMPTY")
        keymaps.append((km, km.keymap_items.new("tattoo.grab", "G", "PRESS")))
    bpy.app.handlers.depsgraph_update_post.append(follow_mirrors)


def unregister():
    if follow_mirrors in bpy.app.handlers.depsgraph_update_post:
        bpy.app.handlers.depsgraph_update_post.remove(follow_mirrors)
    for km, item in keymaps:
        km.keymap_items.remove(item)
    keymaps.clear()
    del bpy.types.Scene.tattoo_align
    del bpy.types.Scene.tattoo_body
    for c in reversed(classes):
        bpy.utils.unregister_class(c)


if __name__ == "__main__":
    register()
