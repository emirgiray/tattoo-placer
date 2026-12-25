# Tattoo Placer

A Blender add-on that puts any image on a character as a tattoo. The image walks along the skin instead of being projected at it, so it wraps around arms, shoulders and legs without flaps, gaps or a visible background.

**[Try it in your browser](https://emirgiray.github.io/tattoo-placer/app/)** · **[Website](https://emirgiray.github.io/tattoo-placer/)** · **[Download](https://github.com/emirgiray/tattoo-placer/releases/latest/download/tattoo_placer.py)**

![A 3D body with a moon tattoo on the chest, and a leaf branch and a geometric band mirrored on both arms](docs/img/mirror.webp)

| Shrinkwrap projection | Tattoo Placer |
|---|---|
| ![The image plane sticks out past the side of the arm](docs/img/before.webp) | ![The same image wrapped around the arm](docs/img/after.webp) |

Same image, same spot on the arm.

## Try it in your browser

![The web version: a 3D body with tattoos next to the layer list and the move, rotate, size, mirror and flip buttons](docs/img/app.webp)

The [web version](https://emirgiray.github.io/tattoo-placer/app/) needs no Blender and runs on phones, tablets and computers. It opens with a base human. Add an image, then drag it along the body.

- **Move, Rotate, Size:** pick one, then drag the tattoo. With two fingers on the tattoo you can do all three at once.
- **Mirror and Flip:** put a linked copy on the other side, or flip the artwork.
- **Layers:** see every image you placed, choose one, hide it, or drag it in front of the others.
- **Color:** pick a skin tone or any other color for the body.
- **Model:** upload your own GLB, GLTF, FBX, OBJ or STL.
- **Save project:** puts your tattoos, images and model in one `.tattoo` file. Open it on your phone or another computer to continue.
- **Save picture:** downloads what you see as a PNG.

Your images and models stay on your device. Nothing is uploaded to a server.

## Install

Made and tested with **Blender 5.3**. Other versions are untested, and 4.x is not expected to work.

1. Download [`tattoo_placer.py`](https://github.com/emirgiray/tattoo-placer/releases/latest/download/tattoo_placer.py).
2. In Blender, open **Edit > Preferences > Add-ons**, click the arrow at the top right and choose **Install from Disk**.
3. Pick the file and make sure the add-on is ticked.

It needs no other add-ons.

## Use

1. In the 3D view, press **N** and open the **Tattoo** tab.
2. Choose your character's mesh under **Body**.
3. Click **Add Tattoo from Image** and pick a picture. Dark art on a white background works straight away.
4. Move the mouse over the body and click to place it.

![The Tattoo panel in Blender next to a body with tattoos](docs/img/panel.webp)

### While moving a tattoo

Select a tattoo and press **G**, or click **Move on Body**.

| Input | Does |
|---|---|
| Click or Enter | Place it |
| Wheel | Size |
| Shift + wheel | Rotate |
| A | Switch Align Rotation to Body |
| Middle mouse | Orbit the view |
| Right click or Esc | Cancel |

**G** works as usual on everything that isn't a tattoo.

### Panel

| Control | Does |
|---|---|
| **Align Rotation to Body** | On: tattoos turn to run along the arm, leg or torso as you move them. Off: they keep their angle. |
| **Mirror X / Y / Z** | Adds a linked copy on the other side. Moving, rotating or scaling either one changes both. Press again to remove the copy. |
| **Flip X / Y / Z** | Flips the artwork left to right, top to bottom, or upside down. Press again to reset. |
| **Smoothing** | Raise it if a tattoo pinches in a fold. |
| **Offset** | Distance above the skin. |
| **Background removal** | Color ramp: black is ink, white disappears. |
| **Dark Background** | Set to 1 for light art on black. |
| **Image Colors** | 1 keeps the picture's colors, 0 uses the ink color. |
| **Convert Selected Decals** | Turns existing image planes into tattoos. The originals are kept, hidden. |

## Good to know

- Tattoos are live geometry nodes, so they can be moved or edited at any time and render in Cycles and EEVEE.
- The setup is saved in your `.blend`. Other people can open and render it without the add-on.
- To share a scene, use **File > External Data > Pack Resources** first so the images travel with it.
- Scale tattoos evenly. Stretching along one axis isn't supported.
- The add-on makes no network requests and collects nothing.

## How it works

Each vertex of the image plane starts at the tattoo's centre and walks outward across the surface in 32 small steps, snapping to the skin and turning with it each time. It never leaves the body, so there is no projection ray that can miss.

## Building the web version

The page is in `docs/app`, its source in `web/src`. After changing the source:

```
cd web
npm install
npm run build
```

`npm run dev` serves it at `http://localhost:5178/app/` and rebuilds as you edit.

## Feedback

Found a bug or have an idea? [Open an issue](https://github.com/emirgiray/tattoo-placer/issues). Please include your Blender version.

## License

[GPL-3.0-or-later](LICENSE). Built with Claude. The demo artwork was made for this project.

The human in the pictures and the web version is ["Male body base mesh (highpoly)"](https://sketchfab.com/3d-models/male-body-base-mesh-highpoly-9311f4f8fa1a4fe4bb0027ff7e8fd795) by [Mandrake](https://sketchfab.com/mandrake_3d), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). It was rescaled, and `docs/app/human.glb` is a simplified version. This model stays under CC BY 4.0, not the GPL.

The web version uses [three.js](https://threejs.org) and [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) (MIT), and the [Draco](https://github.com/google/draco) decoder (Apache 2.0).
