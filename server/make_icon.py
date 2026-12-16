# -*- coding: utf-8 -*-
"""生成 exe 的图标 server/workbench.ico，只用标准库。
图案和应用左上角的标志一致：蓝紫渐变的圆角方块，上面三根白色的柱子。

用法：py server/make_icon.py     改了图案之后重新执行，再重新打包 exe（py -3.12 server/build_exe.py）"""
import math
import os
import struct

SIZES = [16, 32, 48, 256]
TOP_LEFT = (0x2f, 0x6f, 0xed)      # 和 styles.css 里 --primary 一致
BOTTOM_RIGHT = (0x7c, 0x4d, 0xff)  # 和 .brand-mark 的渐变终点一致
BARS = [0.30, 0.48, 0.66]          # 三根柱子的高度（相对图标边长）


def rounded_box(x, y, size, radius):
    """点到圆角方块边缘的有符号距离，不大于 0 就是在方块里面"""
    half = size / 2.0
    qx = abs(x - half) - (half - radius)
    qy = abs(y - half) - (half - radius)
    return min(max(qx, qy), 0.0) + math.hypot(max(qx, 0.0), max(qy, 0.0)) - radius


def in_bar(x, y, size):
    bar, gap = size * 0.13, size * 0.075
    left = (size - (len(BARS) * bar + (len(BARS) - 1) * gap)) / 2.0
    bottom = size * 0.73
    for i, height in enumerate(BARS):
        x0 = left + i * (bar + gap)
        if x0 <= x <= x0 + bar and bottom - size * height <= y <= bottom:
            return True
    return False


def render(size):
    """每个像素取 4×4 个采样点算覆盖率，边缘才有抗锯齿。返回 size×size 的 (r, g, b, a) 列表，按行排列"""
    ss = 4
    pixels = []
    for py in range(size):
        row = []
        for px in range(size):
            cover, bar_hits = 0, 0
            for sy in range(ss):
                for sx in range(ss):
                    x, y = px + (sx + 0.5) / ss, py + (sy + 0.5) / ss
                    if rounded_box(x, y, size, size * 0.22) <= 0:
                        cover += 1
                        if in_bar(x, y, size):
                            bar_hits += 1
            t = min(1.0, max(0.0, (px + py) / float(2 * size - 2)))
            color = [TOP_LEFT[i] + (BOTTOM_RIGHT[i] - TOP_LEFT[i]) * t for i in range(3)]
            if cover:
                k = bar_hits / float(cover)
                color = [c + (255 - c) * k for c in color]
            row.append(tuple(int(round(c)) for c in color) + (int(round(255 * cover / float(ss * ss))),))
        pixels.append(row)
    return pixels


def bmp_image(pixels):
    """ICO 里的一张图：位图头 + 像素（自下而上，BGRA）+ 全 0 的掩码（透明与否由 alpha 决定）"""
    size = len(pixels)
    body = bytearray()
    for y in range(size - 1, -1, -1):
        for x in range(size):
            r, g, b, a = pixels[y][x]
            body += struct.pack('<BBBB', b, g, r, a)
    mask_row = ((size + 31) // 32) * 4
    header = struct.pack('<IiiHHIIiiII', 40, size, size * 2, 1, 32, 0, len(body) + mask_row * size, 0, 0, 0, 0)
    return bytes(header) + bytes(body) + bytes(mask_row * size)


def main():
    images = [(s, bmp_image(render(s))) for s in SIZES]
    out = bytearray(struct.pack('<HHH', 0, 1, len(images)))
    offset = 6 + 16 * len(images)
    for size, data in images:
        out += struct.pack('<BBBBHHII', size % 256, size % 256, 0, 0, 1, 32, len(data), offset)  # 256 在这里记作 0
        offset += len(data)
    for _, data in images:
        out += data
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'workbench.ico')
    with open(path, 'wb') as f:
        f.write(out)
    print('已生成 %s（%d 字节，含 %s 像素四种尺寸）' % (path, len(out), '/'.join(str(s) for s in SIZES)))


if __name__ == '__main__':
    main()
