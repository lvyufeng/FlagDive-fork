"""Render E4 snapshots without advancing the physics clock."""
import base64
import io
import json
import sys
from xml.etree import ElementTree as ET

from PIL import Image


def occlude_belt(image, *, full=False):
    """Fixed screen over the right segment or the whole E4 belt."""
    if image.size != (1024, 512):
        raise ValueError("Unexpected E4 camera size")
    image.paste((112, 112, 112), (0 if full else 384, 192, 1024, 320))


def grip_crop(image, tip, span_y):
    """Keep the measured tip centered. Reject any crop that would need padding."""
    width, height = image.size
    scale = height / span_y
    u = round(width / 2 + tip[0] * scale)
    v = round(height / 2 + (240 - tip[2]) * scale)
    if not (96 <= u <= width - 96 and 96 <= v <= height - 96):
        return None
    return image.crop((u - 96, v - 96, u + 96, v + 96))


def main():
    if sys.argv[1:] == ["--belt"]:
        from innata_belt import belt_image
        belt_image(sys.stdin.buffer.read()).save(sys.stdout.buffer, "JPEG", quality=95)
        return
    import mujoco

    stream = sys.argv[1:] == ["--stream"]
    scene = json.loads(sys.stdin.readline())
    root = ET.fromstring(scene["xml"])
    camera = scene["camera"]
    width, height = camera["width"], camera["height"]
    ET.SubElement(root.find("worldbody"), "camera", name="overhead",
                  pos=f'0 {camera["centerY"]/1000} 2', xyaxes="1 0 0 0 1 0",
                  orthographic="true", fovy=str(camera["spanY"]/1000))
    # Same scale as the overhead camera. Image axes are world +X and -Z.
    ET.SubElement(root.find("worldbody"), "camera", name="front",
                  pos="0 -2 0.24", xyaxes="1 0 0 0 0 1",
                  orthographic="true", fovy=str(camera["spanY"]/1000))
    model = mujoco.MjModel.from_xml_string(ET.tostring(root, encoding="unicode"))
    model.vis.global_.offwidth = width
    model.vis.global_.offheight = height
    data = mujoco.MjData(model)
    with mujoco.Renderer(model, height, width) as renderer:
        while True:
            data.qpos[:] = scene["qpos"]
            mujoco.mj_forward(model, data)
            tip = scene.get("tip_mm")
            renderer.update_scene(data, camera="front" if tip is not None else "overhead")
            image = Image.fromarray(renderer.render())
            if tip is not None:
                image = grip_crop(image, tip, camera["spanY"])
            elif scene.get("occluded"):
                occlude_belt(image, full=scene["occluded"] == "full")
            if image is None:
                if not stream:
                    raise ValueError("Grip crop outside camera frame")
                print("grip_out_of_frame", flush=True)
            elif not stream:
                image.save(sys.stdout.buffer, "JPEG", quality=95)
                return
            else:
                output = io.BytesIO()
                image.save(output, "JPEG", quality=95)
                print(base64.b64encode(output.getvalue()).decode("ascii"), flush=True)
            line = sys.stdin.readline()
            if not line:
                return
            scene = json.loads(line)


if __name__ == "__main__":
    main()
