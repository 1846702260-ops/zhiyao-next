#!/usr/bin/env python3
"""生成内置中性宠物「小星」的宠物包（本仓自有素材，不来自上游）。

输出：app/assets/pets/spark/{pack.json,*.png}

为什么有这个东西：上游三套宠物（Deepy 小鲸鱼 / 鲸娘 / 小粉鱼）的版权归
ccch1mneyyy（DSH-TUI），不在 AGPL-3.0 内，衍生发行必须换成自己的素材
（ASSETS.md）。本仓不再打包它们，但宠物系统要保留一个默认可用的角色，
所以这里用代码画一只纯几何的小星——没有鲸鱼、没有角色设定、没有上游图形。

画法：20×20 像素画布，逐帧直接画，再按 8× 最近邻放大成 160×160 的精灵格，
和上游宠物包的精灵约定一致（pixelArt + scale + canvas + contentBox）。
"""
from __future__ import annotations

import json
import math
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "assets" / "pets" / "spark"

PX = 8                      # 精灵放大倍数（每个画布像素 = 8 个图像像素）
W = H = 20                  # 画布边长（画布单位）
COLS = 8                    # 精灵图每行列数
BODY = (255, 201, 92, 255)      # 暖金
EDGE = (214, 146, 44, 255)      # 描边
EYE = (58, 44, 24, 255)
CHEEK = (255, 160, 122, 255)
SPARK = (255, 240, 190, 255)

CX, CY = 10.0, 11.0         # 身体中心（画布坐标）
R_OUT, R_IN = 6.4, 2.5      # 四角星的外/内半径


def star_points(dy: float = 0.0) -> list[tuple[float, float]]:
    """四角星（内凹），尖角朝上下左右。"""
    pts = []
    for i in range(8):
        ang = -math.pi / 2 + i * math.pi / 4
        r = R_OUT if i % 2 == 0 else R_IN
        pts.append((CX + r * math.cos(ang), CY + dy + r * math.sin(ang)))
    return pts


def draw_frame(dy: float = 0.0, eyes: str = "open", look: int = 0, alpha: int = 255) -> Image.Image:
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    pts = star_points(dy)

    # 描边：同形状向外 1px 的黑金边，先画大一号
    outer = [(CX + (x - CX) * 1.14, CY + dy + (y - CY) * 1.14) for x, y in pts]
    d.polygon(outer, fill=EDGE)
    d.polygon(pts, fill=BODY)
    # 左上高光
    d.line([(CX - 2.5, CY - 3.0 + dy), (CX - 0.5, CY - 4.0 + dy)], fill=SPARK, width=1)

    # 眼睛
    ex = CX - 2.0 + look
    if eyes == "open":
        d.rectangle([ex, CY - 1.0 + dy, ex + 1, CY + 0.6 + dy], fill=EYE)
        d.rectangle([CX + 1.4 + look, CY - 1.0 + dy, CX + 2.4 + look, CY + 0.6 + dy], fill=EYE)
    elif eyes == "blink":
        d.line([(ex, CY + dy), (ex + 1, CY + dy)], fill=EYE, width=1)
        d.line([(CX + 1.4 + look, CY + dy), (CX + 2.4 + look, CY + dy)], fill=EYE, width=1)
    else:  # closed / sleeping
        d.line([(ex, CY + 0.4 + dy), (ex + 1, CY - 0.2 + dy)], fill=EYE, width=1)
        d.line([(CX + 1.4 + look, CY - 0.2 + dy), (CX + 2.4 + look, CY + 0.4 + dy)], fill=EYE, width=1)

    # 腮红
    if eyes != "closed":
        d.point([(CX - 3.4, CY + 1.6 + dy)], fill=CHEEK)
        d.point([(CX + 3.4, CY + 1.6 + dy)], fill=CHEEK)

    if alpha < 255:
        a = im.split()[3].point(lambda v: v * alpha // 255)
        im.putalpha(a)
    return im


def sheet(frames: list[Image.Image], name: str) -> dict:
    rows = (len(frames) + COLS - 1) // COLS
    out = Image.new("RGBA", (COLS * W * PX, rows * H * PX), (0, 0, 0, 0))
    for i, f in enumerate(frames):
        big = f.resize((W * PX, H * PX), Image.NEAREST)
        out.paste(big, ((i % COLS) * W * PX, (i // COLS) * H * PX))
    out.save(OUT / name)
    return {
        "sheet": name,
        "frameW": W * PX,
        "frameH": H * PX,
        "cols": COLS,
        "box": {"x": 2, "y": 2, "w": 16, "h": 16},
        "loop": True,
        "ms": len(frames) * 110,
        "frames": [{"i": i, "ms": 110} for i in range(len(frames))],
    }


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)

    idle = [draw_frame(dy=dy, eyes=("open" if i != 5 else "blink")) for i, dy in enumerate([0, -0.5, -1, -0.5, 0, 0.5, 0.5, 0])]
    look = [draw_frame(dy=0, look=dx) for dx in (0, 1, 1, 0, -1, -1, 0, 0)]
    think = [draw_frame(dy=0, eyes="open", look=1) for _ in range(3)] + \
            [draw_frame(dy=-0.5, eyes="blink", look=1) for _ in range(3)] + \
            [draw_frame(dy=0, eyes="open", look=1) for _ in range(2)]
    work = [draw_frame(dy=dy) for dy in (0, -1, -2, -1, 0, -1, -2, -1)]
    sleep = [draw_frame(dy=dy, eyes="closed") for dy in (0, 0.5, 1, 1, 0.5, 0)]
    wake = [draw_frame(dy=0, eyes=e) for e in ("closed", "blink", "open", "open", "blink", "open")]
    nap = [draw_frame(dy=0, eyes="closed") for _ in range(2)]

    anims = {
        "idle": sheet(idle, "idle.png"),
        "idle-look": sheet(look, "idle-look.png"),
        "thinking": sheet(think, "thinking.png"),
        "working": sheet(work, "working.png"),
        "sleeping": sheet(sleep, "sleeping.png"),
        "waking": sheet(wake, "waking.png"),
        "content": sheet(nap, "content.png"),
    }

    pack = {
        "schema": 1,
        "id": "spark",
        "name": "小星",
        "author": "1846702260-ops",
        "license": "本仓自有 · AGPL-3.0",
        "source": "tool/make_spark_pet.py（纯程序绘制，无上游图形）",
        "pixelArt": True,
        "scale": PX,
        "canvas": {"w": W, "h": H},
        "anchor": {"x": CX, "baseline": 18},
        "contentBox": {"x": 2, "y": 2, "w": 16, "h": 16},
        "hitBoxes": {
            "default": {"x": 4, "y": 4, "w": 13, "h": 13},
            "wide": {"x": 2, "y": 2, "w": 16, "h": 16},
            "sleeping": {"x": 4, "y": 6, "w": 13, "h": 11},
            "byAnim": {"thinking": {"x": 3, "y": 3, "w": 15, "h": 15}},
            "wideAnims": ["working", "waking"],
            "sleepingAnims": ["sleeping"],
        },
        "animations": anims,
        "states": {
            "idle": ["idle", "idle-look"],
            "thinking": ["thinking"],
            "working": ["working"],
            "juggling": ["working"],
            "sweeping": ["working"],
            "notification": ["idle-look"],
            "attention": ["idle-look"],
            "error": ["idle"],
            "carrying": ["working"],
            "sleeping": ["sleeping"],
            "waking": ["waking"],
        },
        "idlePool": {"anims": [{"anim": "idle-look", "ms": 2400, "weight": 0.35}],
                     "everyMs": {"mean": 90000, "min": 40000, "max": 180000}},
        "timings": {"minDisplay": 900, "autoReturn": 2400, "playMs": {"content": 2400}},
        "sleep": {"afterMs": 90000},
        "roam": {"flip": False},
    }
    (OUT / "pack.json").write_text(json.dumps(pack, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("wrote", OUT)


if __name__ == "__main__":
    main()
