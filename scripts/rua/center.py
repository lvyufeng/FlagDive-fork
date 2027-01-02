"""Optional local centering for a saturated parcel against a gray belt."""
import json
import sys

import numpy as np
from PIL import Image


class ColorMismatch(ValueError):
    """An isolated candidate failed the requested hue check."""


def belt_visible(image, color):
    """Negative evidence only. No coordinates or parcel identity."""
    if image.size != (1024, 512) or image.mode != "RGB":
        raise ValueError("Unexpected E4 camera frame")
    rgb = np.asarray(image.crop((0, 192, 1024, 320)), dtype=np.int16)
    channel = {"red": 0, "blue": 2}[color]
    others = np.maximum(rgb[:, :, 1], rgb[:, :, 2 - channel])
    return bool(np.count_nonzero(rgb[:, :, channel] - others > 45) >= 400)


def center(image, x, y, radius=96, color=None):
    # First require one complete local region, independent of the requested hue.
    width, height = image.size
    u, v = round(x * width / 1000), round(y * height / 1000)
    crop = np.asarray(image.crop((u-radius, v-radius, u+radius, v+radius)))
    rows, cols = np.nonzero(np.ptp(crop, axis=2) > 45)
    if len(rows) < 400:
        return None
    for axis in (rows, cols):
        if axis.min() == 0 or axis.max() == 2*radius-1 or not 26 <= np.ptp(axis) <= 50:
            return None
    if color is not None:
        # A veto only. Never discard competitors to make the crop pass.
        rgb = np.median(crop[rows, cols], axis=0)
        channel = {"red": 0, "blue": 2}[color]
        if rgb[channel] - max(np.delete(rgb, channel)) <= 45:
            raise ColorMismatch("Parcel color mismatch")
    return dict(x=round((u-radius+cols.mean()+.5)*1000/width),
                y=round((v-radius+rows.mean()+.5)*1000/height))


if __name__ == "__main__":
    with Image.open(sys.stdin.buffer) as rgb:
        if sys.argv[1] == "--visible":
            print(json.dumps(belt_visible(rgb, sys.argv[2])))
            sys.exit(0)
        try:
            result = center(rgb, *map(int, sys.argv[1:4]), color=sys.argv[4] if len(sys.argv) == 5 else None)
        except ColorMismatch:
            result = {"error": "color_mismatch"}
        print(json.dumps(result))
