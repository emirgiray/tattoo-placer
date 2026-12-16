# Tattoo Placer

A Blender add-on that puts any image on a character as a tattoo. The image walks along the skin instead of being projected at it, so it wraps around arms, shoulders and legs without flaps, gaps or a visible background.

**[Website](https://emirgiray.github.io/tattoo-placer/)** · **[Download](https://github.com/emirgiray/tattoo-placer/releases/latest/download/tattoo_placer.py)**

![A clay mannequin with a leaf branch, a geometric band and a moon tattoo, mirrored on both arms](docs/img/mirror.webp)

| Shrinkwrap projection | Tattoo Placer |
|---|---|
| ![The image plane sticks out past the side of the arm](docs/img/before.webp) | ![The same image wrapped around the arm](docs/img/after.webp) |

Same image, same spot on the arm.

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

![The Tattoo panel in Blender](docs/img/panel.webp)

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

## Feedback

Found a bug or have an idea? [Open an issue](https://github.com/emirgiray/tattoo-placer/issues). Please include your Blender version.

## License

[GPL-3.0-or-later](LICENSE). Built with Claude. The demo artwork and mannequin were made for this project.
