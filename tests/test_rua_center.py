"""Optional camera tests, run in the RUA rendering environment."""
import unittest

import numpy as np
from PIL import Image

from scripts.rua.camera import grip_crop, occlude_belt
from scripts.rua.center import ColorMismatch, belt_visible, center


class GripCropTest(unittest.TestCase):
    def test_tip_stays_centered_at_all_four_edges(self):
        for x, z, u, v in ((-520, 240, 96, 256), (520, 240, 928, 256),
                           (0, 440, 512, 96), (0, 40, 512, 416)):
            image = Image.new("RGB", (1024, 512), "gray")
            image.putpixel((u, v), (255, 0, 0))
            crop = grip_crop(image, [x, 0, z], 640)
            self.assertEqual(crop.size, (192, 192))
            self.assertEqual(crop.getpixel((96, 96)), (255, 0, 0))

    def test_rejects_one_pixel_overflow_and_outer_pick_limits(self):
        image = Image.new("RGB", (1024, 512), "gray")
        for x, z in ((-521, 240), (521, 240), (0, 441), (0, 39), (-550, 240), (550, 240)):
            self.assertIsNone(grip_crop(image, [x, 0, z], 640))


class CenterTest(unittest.TestCase):
    def setUp(self):
        self.rgb = np.full((512, 1024, 3), 110, dtype=np.uint8)
        self.rgb[236:276, 236:276] = [32, 82, 156]
        self.rgb[236:276, 748:788] = [156, 82, 32]

    def test_fixed_screen_hides_one_color_from_both_checks(self):
        image = Image.fromarray(self.rgb)
        self.assertTrue(belt_visible(image, "red"))
        occlude_belt(image)
        self.assertFalse(belt_visible(image, "red"))
        self.assertTrue(belt_visible(image, "blue"))
        self.assertIsNone(center(image, 750, 500, color="red"))
        self.assertEqual(center(image, 250, 500, color="blue"), {"x": 250, "y": 500})
        with self.assertRaises(ColorMismatch):
            center(image, 250, 500, color="red")
        occlude_belt(image, full=True)
        self.assertFalse(belt_visible(image, "blue"))
        self.assertFalse(belt_visible(image, "red"))

    def test_visibility_excludes_bins_and_rejects_weak_or_sparse_color(self):
        image = Image.new("RGB", (1024, 512), "gray")
        image.paste((255, 0, 0), (100, 400, 180, 480))
        image.paste((10, 40, 255), (236, 236, 276, 276))
        image.paste((145, 100, 100), (400, 200, 450, 250))
        image.paste((255, 0, 0), (600, 200, 620, 219))
        self.assertFalse(belt_visible(image, "red"))
        image.paste((255, 0, 0), (600, 219, 620, 220))
        self.assertTrue(belt_visible(image, "red"))
        with self.assertRaises(ValueError):
            belt_visible(image.crop((0, 0, 192, 192)), "red")

    def test_follows_local_point_regardless_of_hue(self):
        image = Image.fromarray(self.rgb)
        self.assertEqual(center(image, 280, 450), {"x": 250, "y": 500})
        self.assertEqual(center(image, 700, 560), {"x": 750, "y": 500})

    def test_no_global_fallback_or_partial_parcel(self):
        image = Image.fromarray(self.rgb)
        for x in (0, 335, 500, 1000):
            self.assertIsNone(center(image, x, 500))

    def test_wider_acquisition_crop_still_needs_a_complete_isolated_parcel(self):
        image = Image.fromarray(self.rgb)
        self.assertIsNone(center(image, 350, 500))
        self.assertEqual(center(image, 350, 500, 160), {"x": 250, "y": 500})
        self.assertIsNone(center(image, 395, 500, 160))
        self.assertIsNone(center(image, 500, 500, 160))
        self.rgb[236:276, 436:476] = [156, 82, 32]
        self.assertIsNone(center(Image.fromarray(self.rgb), 350, 500, 160))

    def test_competing_regions_are_rejected(self):
        self.rgb[236:276, 290:330] = [156, 82, 32]
        self.assertIsNone(center(Image.fromarray(self.rgb), 250, 500))

    def test_color_can_veto_but_never_resolve_a_competing_region(self):
        image = Image.fromarray(self.rgb)
        self.assertEqual(center(image, 350, 500, 160, "blue"), {"x": 250, "y": 500})
        with self.assertRaises(ColorMismatch):
            center(image, 350, 500, 160, "red")
        with self.assertRaises(ColorMismatch):
            center(image, 750, 500, 96, "blue")
        self.assertIsNone(center(image, 500, 500, 96, "blue"))
        self.rgb[236:276, 436:476] = [156, 82, 32]
        self.assertIsNone(center(Image.fromarray(self.rgb), 350, 500, 160, "blue"))


if __name__ == "__main__":
    unittest.main()
