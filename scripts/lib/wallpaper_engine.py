"""Extract the main picture from Wallpaper Engine "scene" items.

Usage: wallpaper_engine.py <workshop content dir> <output dir> <item id>=<name> [...]

A scene.pkg holds the scene's files; its pictures are .tex textures. The scene's backdrop is
the largest texture that stores a plain PNG or JPEG, which is written out unchanged.

pkg: [u32 len][magic][u32 count], count x ([u32 len][name][u32 offset][u32 size]); data follows
     the table and offsets count from its start.
tex: "TEXV000x\\0" "TEXI0001\\0" [7 x i32] "TEXB000x\\0" [i32 images] (+ i32 format for TEXB0003+,
     + i32 for TEXB0004), then per image [i32 mipmaps], per mipmap [i32 w, h]
     (+ [i32 lz4, decompressed size] for TEXB0002+) [i32 size][bytes].
"""
import struct
import sys

PNG = b"\x89PNG\r\n\x1a\n"
JPEG = b"\xff\xd8\xff"


def read_pkg(path):
    data = open(path, "rb").read()
    n = struct.unpack_from("<I", data, 0)[0]
    pos = 4 + n
    count = struct.unpack_from("<I", data, pos)[0]
    pos += 4
    entries = []
    for _ in range(count):
        n = struct.unpack_from("<I", data, pos)[0]
        name = data[pos + 4:pos + 4 + n].decode("utf-8", "replace")
        offset, size = struct.unpack_from("<II", data, pos + 4 + n)
        pos += 12 + n
        entries.append((name, offset, size))
    return {name: data[pos + offset:pos + offset + size] for name, offset, size in entries}


def first_image(tex):
    """The texture's first mipmap when it is an embedded PNG or JPEG, else None."""
    pos = 9 + 9 + 28
    container = tex[pos:pos + 8].decode("ascii", "replace")
    pos += 9
    pos += 4  # image count
    if container in ("TEXB0003", "TEXB0004"):
        if struct.unpack_from("<i", tex, pos)[0] == -1:
            return None  # raw pixels, not a stored file
        pos += 4
    if container == "TEXB0004":
        pos += 4
    pos += 4 + 8  # mipmap count, width, height
    lz4 = 0
    if container != "TEXB0001":
        lz4 = struct.unpack_from("<i", tex, pos)[0]
        pos += 8
    size = struct.unpack_from("<i", tex, pos)[0]
    image = tex[pos + 4:pos + 4 + size]
    return None if lz4 or not (image.startswith(PNG) or image.startswith(JPEG)) else image


def main():
    content, out, *items = sys.argv[1:]
    for item in items:
        item_id, name = item.split("=", 1)
        files = read_pkg(f"{content}/{item_id}/scene.pkg")
        images = [img for path, tex in files.items() if path.endswith(".tex") for img in [first_image(tex)] if img]
        if not images:
            print(f"{item_id}: no embedded picture found", file=sys.stderr)
            continue
        image = max(images, key=len)
        path = f"{out}/{name}{'.png' if image.startswith(PNG) else '.jpg'}"
        open(path, "wb").write(image)
        print(path)


if __name__ == "__main__":
    main()
