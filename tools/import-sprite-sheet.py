#!/usr/bin/env python3
"""
tools/import-sprite-sheet.py
Lossless 1:1 sprite-sheet importer for magpie-digital-pet (4x2 layout -> 0.png..14.png).

Usage:
  python tools/import-sprite-sheet.py <sheet_path> --species "<SpriteDirName>" [--flip-x] [--bg magenta|green] [--no-strip-sleep-extra] [--preview <path>]
"""

import argparse
import hashlib
from collections import deque
from pathlib import Path
import numpy as np
from PIL import Image

BASE_W, BASE_H = 54, 48
ROOT_DIR = Path(__file__).resolve().parent.parent


def _border_connected_bg(loose_bg: np.ndarray, pure_bg: np.ndarray) -> np.ndarray:
    """Keep exterior border-connected bg plus enclosed pockets anchored by pure chroma-key cores."""
    h, w = loose_bg.shape
    try:
        from scipy.ndimage import label
        lbl, n = label(loose_bg)
        border_ids = set(lbl[0, :].tolist()) | set(lbl[-1, :].tolist()) | set(lbl[:, 0].tolist()) | set(lbl[:, -1].tolist())
        border_ids.discard(0)
        bg = np.isin(lbl, list(border_ids))
        for cid in range(1, n + 1):
            if cid in border_ids:
                continue
            mask = (lbl == cid)
            sz = int(mask.sum())
            if sz >= 4 and int(pure_bg[mask].sum()) >= max(2, int(sz * 0.25)):
                bg |= mask
        return bg
    except ImportError:
        bg = np.zeros((h, w), dtype=bool)
        q = deque()
        for x in range(w):
            for y in (0, h - 1):
                if loose_bg[y, x] and not bg[y, x]:
                    bg[y, x] = True
                    q.append((y, x))
        for y in range(h):
            for x in (0, w - 1):
                if loose_bg[y, x] and not bg[y, x]:
                    bg[y, x] = True
                    q.append((y, x))
        while q:
            cy, cx = q.popleft()
            for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                ny, nx = cy + dy, cx + dx
                if 0 <= ny < h and 0 <= nx < w and loose_bg[ny, nx] and not bg[ny, nx]:
                    bg[ny, nx] = True
                    q.append((ny, nx))
        return bg


def key_background(rgb: np.ndarray, bg_mode: str = "magenta") -> np.ndarray:
    r = rgb[:, :, 0].astype(np.int16)
    g = rgb[:, :, 1].astype(np.int16)
    b = rgb[:, :, 2].astype(np.int16)

    if bg_mode == "green":
        loose_bg = (g > 160) & (r < 120) & (b < 120) & (g - np.maximum(r, b) > 55) & (np.abs(r - b) <= 45)
        pure_bg = (g > 230) & (r < 32) & (b < 32) & (np.abs(r - b) <= 18)
    else:
        loose_bg = (r > 165) & (b > 165) & (g < 115) & (np.minimum(r, b) - g > 60) & (np.abs(r - b) <= 45)
        pure_bg = (r > 230) & (b > 230) & (g < 32) & (np.abs(r - b) <= 18)

    bg = _border_connected_bg(loose_bg, pure_bg)
    alpha = np.where(bg, 0, 255).astype(np.uint8)
    h, w = alpha.shape

    for thresh in (55, 42):
        padded = np.pad(alpha == 0, 1, mode="constant", constant_values=True)
        adj_bg = (
            padded[:-2, 1:-1] | padded[2:, 1:-1] |
            padded[1:-1, :-2] | padded[1:-1, 2:]
        )
        if bg_mode == "green":
            fringe = adj_bg & (alpha > 0) & (np.abs(r - b) <= 35) & ((g - np.maximum(r, b) > thresh) | ((g > 175) & (r < 115) & (b < 115)))
        else:
            fringe = adj_bg & (alpha > 0) & (np.abs(r - b) <= 35) & ((np.minimum(r, b) - g > thresh) | ((r > 180) & (b > 180) & (g < 110)))
        alpha[fringe] = 0

    # Remove tiny stray speckles (< 6 source pixels)
    visited = np.zeros((h, w), dtype=bool)
    for y in range(h):
        for x in range(w):
            if alpha[y, x] > 0 and not visited[y, x]:
                q = deque([(y, x)])
                visited[y, x] = True
                comp = [(y, x)]
                while q:
                    cy, cx = q.popleft()
                    for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                        ny, nx = cy + dy, cx + dx
                        if 0 <= ny < h and 0 <= nx < w and alpha[ny, nx] > 0 and not visited[ny, nx]:
                            visited[ny, nx] = True
                            q.append((ny, nx))
                            comp.append((ny, nx))
                if len(comp) < 6:
                    for cy, cx in comp:
                        alpha[cy, cx] = 0

    return np.dstack([rgb, alpha])


def strip_label_bands(rgba: np.ndarray) -> np.ndarray:
    """Drop narrow header/footer text label bands separated from the main sprite band."""
    alpha = rgba[:, :, 3] > 0
    ch, cw = alpha.shape
    row_counts = alpha.sum(axis=1)
    row_has = row_counts > 4

    bands = []
    in_b = False
    start = 0
    for y, v in enumerate(row_has):
        if v and not in_b:
            start = y
            in_b = True
        elif not v and in_b:
            bands.append((start, y - 1, int(row_counts[start:y].sum())))
            in_b = False
    if in_b:
        bands.append((start, ch - 1, int(row_counts[start:ch].sum())))

    if len(bands) <= 1:
        return rgba

    main_idx = max(range(len(bands)), key=lambda i: (bands[i][1] - bands[i][0], bands[i][2]))
    main_y0, main_y1, _ = bands[main_idx]
    out = rgba.copy()
    for i, (y0, y1, _) in enumerate(bands):
        if i == main_idx:
            continue
        bh = y1 - y0 + 1
        is_header = y1 <= int(ch * 0.23) and (main_y0 - y1 - 1) >= 10 and bh < ch * 0.16
        is_footer = y0 >= int(ch * 0.78) and (y0 - main_y1 - 1) >= 10 and bh < ch * 0.16
        if is_header or is_footer:
            out[y0:y1 + 1, :, :] = 0
    return out


def strip_sleep_zzz(rgba: np.ndarray) -> np.ndarray:
    """Drop small dark/neutral Zzz fragments on SLEEP while keeping colorful accessories like floating halos."""
    alpha = rgba[:, :, 3]
    h, w = alpha.shape
    visited = np.zeros((h, w), dtype=bool)
    comps = []
    for y in range(h):
        for x in range(w):
            if alpha[y, x] > 0 and not visited[y, x]:
                q = deque([(y, x)])
                visited[y, x] = True
                comp = [(y, x)]
                while q:
                    cy, cx = q.popleft()
                    for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                        ny, nx = cy + dy, cx + dx
                        if 0 <= ny < h and 0 <= nx < w and alpha[ny, nx] > 0 and not visited[ny, nx]:
                            visited[ny, nx] = True
                            q.append((ny, nx))
                            comp.append((ny, nx))
                comps.append(comp)
    if len(comps) <= 1:
        return rgba
    main_len = max(len(c) for c in comps)
    out = rgba.copy()
    for comp in comps:
        if len(comp) == main_len or len(comp) >= main_len * 0.25:
            continue
        ys = np.array([p[0] for p in comp])
        xs = np.array([p[1] for p in comp])
        px = rgba[ys, xs, :3].astype(np.float32)
        sat = np.where(px.max(axis=1) > 0, (px.max(axis=1) - px.min(axis=1)) / np.maximum(1.0, px.max(axis=1)), 0.0)
        luma = 0.299 * px[:, 0] + 0.587 * px[:, 1] + 0.114 * px[:, 2]
        # Strip only small dark/achromatic Zzz-like fragments, preserving colored halos/stars
        if float(sat.mean()) < 0.25 and float(luma.mean()) < 130.0:
            out[ys, xs] = 0
    return out


def remove_tiny_grid_specks(grid_rgba: np.ndarray, min_size: int = 3) -> np.ndarray:
    alpha = grid_rgba[:, :, 3]
    h, w = alpha.shape
    visited = np.zeros((h, w), dtype=bool)
    comps = []
    for y in range(h):
        for x in range(w):
            if alpha[y, x] > 0 and not visited[y, x]:
                q = deque([(y, x)])
                visited[y, x] = True
                comp = [(y, x)]
                while q:
                    cy, cx = q.popleft()
                    for dy in (-1, 0, 1):
                        for dx in (-1, 0, 1):
                            if dy == 0 and dx == 0:
                                continue
                            ny, nx = cy + dy, cx + dx
                            if 0 <= ny < h and 0 <= nx < w and alpha[ny, nx] > 0 and not visited[ny, nx]:
                                visited[ny, nx] = True
                                q.append((ny, nx))
                                comp.append((ny, nx))
                comps.append(comp)
    if len(comps) <= 1:
        return grid_rgba
    main_len = max(len(c) for c in comps)
    out = grid_rgba.copy()
    for comp in comps:
        if len(comp) < min_size and len(comp) < main_len * 0.05:
            for cy, cx in comp:
                out[cy, cx] = 0
    return out


def bbox_of(rgba: np.ndarray):
    ys, xs = np.where(rgba[:, :, 3] > 0)
    if len(xs) == 0:
        return None
    return int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())


def find_row_col_bounds(sheet_arr: np.ndarray, row: int, bg_mode: str) -> list[int]:
    """Find 5 x-boundaries [x0, x1, x2, x3, x4] for the 4 cells in a row without slicing projectiles."""
    h, w = sheet_arr.shape[:2]
    ch = h // 2
    cw = w // 4
    y0 = 6 if row == 0 else ch + 6
    y1 = ch - 6 if row == 0 else h - 6
    sub = sheet_arr[y0:y1, :, :]
    r, g, b = sub[:, :, 0].astype(np.int16), sub[:, :, 1].astype(np.int16), sub[:, :, 2].astype(np.int16)
    if bg_mode == "green":
        bg = (g > 160) & (r < 120) & (b < 120) & (g - np.maximum(r, b) > 55)
    else:
        bg = (r > 160) & (b > 160) & (g < 120) & (np.minimum(r, b) - g > 55)
    col_fg = (~bg).sum(axis=0)
    row_h = y1 - y0

    bounds = [6]
    for c in range(1, 4):
        seam = c * cw
        if 0 < col_fg[seam] < int(row_h * 0.85):
            # When ATTACK (row=1, c=1) shoots right across seam, always prefer the gap to the RIGHT of the projectile
            r_end = next((x for x in range(seam + 1, min(w - 6, seam + 110)) if col_fg[x] == 0), None)
            l_end = next((x for x in range(seam - 1, max(6, seam - 110), -1) if col_fg[x] == 0), None)
            pick = None
            if r_end is not None and ((row == 1 and c == 1) or l_end is None or (r_end - seam) <= (seam - l_end)):
                gap_hi = r_end
                while gap_hi + 1 < min(w - 6, seam + 120) and col_fg[gap_hi + 1] == 0:
                    gap_hi += 1
                pick = (r_end + gap_hi) // 2
            elif l_end is not None:
                gap_lo = l_end
                while gap_lo - 1 > max(6, seam - 120) and col_fg[gap_lo - 1] == 0:
                    gap_lo -= 1
                pick = (gap_lo + l_end) // 2
            bounds.append(pick if pick is not None else seam)
        else:
            bounds.append(seam)
    bounds.append(w - 6)
    return bounds


def extract_cells(sheet_path: Path, flip_x: bool, bg_mode: str, strip_sleep_extra: bool, flip_cells: set[int] | None = None):
    sheet = Image.open(sheet_path).convert("RGB")
    sheet_arr = np.array(sheet)
    w, h = sheet.size
    ch = h // 2
    border = 6
    cells = []
    for row in range(2):
        x_bounds = find_row_col_bounds(sheet_arr, row, bg_mode)
        y0 = row * ch + border
        y1 = (row + 1) * ch - border
        for col in range(4):
            cell_idx = row * 4 + col
            x0 = x_bounds[col] + (border if col == 0 else 0)
            x1 = x_bounds[col + 1] - (border if col == 3 else 0)
            crop = sheet.crop((x0, y0, x1, y1))
            do_flip = flip_x ^ (bool(flip_cells) and cell_idx in flip_cells)
            if do_flip:
                crop = crop.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
            rgba = key_background(np.array(crop), bg_mode=bg_mode)
            rgba = strip_label_bands(rgba)
            if strip_sleep_extra and row == 1 and col == 2:
                rgba = strip_sleep_zzz(rgba)
            cells.append(rgba)
    return cells


def best_axis_grid(grad: np.ndarray, step_candidates):
    n = len(grad)
    best_score = -1e18
    best = (float(step_candidates[0]), 0.0, -1e18)
    for step in step_candidates:
        n_offs = max(12, int(round(step * 4)))
        for off in np.linspace(0.0, step, n_offs, endpoint=False):
            boundaries = np.round(np.arange(off, n - 1, step)).astype(int)
            boundaries = boundaries[(boundaries >= 0) & (boundaries < n)]
            centers = np.round(np.arange(off + step * 0.5, n - 1, step)).astype(int)
            centers = centers[(centers >= 0) & (centers < n)]
            if len(boundaries) == 0 or len(centers) == 0:
                continue
            score = float(grad[boundaries].mean() - grad[centers].mean())
            if score > best_score:
                best_score = score
                best = (float(step), float(off), score)
    return best


def estimate_grid_params(rgba: np.ndarray):
    b = bbox_of(rgba)
    x0, y0, x1, y1 = b
    sub = rgba[max(0, y0 - 4):min(rgba.shape[0], y1 + 5), max(0, x0 - 4):min(rgba.shape[1], x1 + 5), :3].astype(np.float32)
    dx = np.abs(np.diff(sub, axis=1)).mean(axis=(0, 2))
    dy = np.abs(np.diff(sub, axis=0)).mean(axis=(1, 2))

    # Coarse scan over [2.5 .. 8.0] then fine scan; favor clean integer steps if within 96% of best
    coarse = np.linspace(2.5, 8.0, 111)
    sx_c, _, score_x = best_axis_grid(dx, coarse)
    sy_c, _, score_y = best_axis_grid(dy, coarse)

    # Check if an integer or shared square step gives near-optimal contrast
    avg_step = (sx_c + sy_c) / 2.0
    fine = np.linspace(max(2.0, avg_step - 0.35), min(9.0, avg_step + 0.35), 71)
    sx, ox, bsx = best_axis_grid(dx, fine)
    sy, oy, bsy = best_axis_grid(dy, fine)

    nearest_int = round(avg_step)
    if 2 <= nearest_int <= 9:
        _, oxi, sxi = best_axis_grid(dx, [float(nearest_int)])
        _, oyi, syi = best_axis_grid(dy, [float(nearest_int)])
        if sxi >= bsx * 0.94 and syi >= bsy * 0.94:
            return float(nearest_int), oxi, float(nearest_int), oyi

    return sx, ox, sy, oy


def pick_medoid_or_dark(pixels_rgb: np.ndarray, outline_thresh: int = 58, outline_ratio: float = 0.35) -> np.ndarray:
    mx = pixels_rgb.max(axis=1)
    dark_mask = mx < outline_thresh
    if dark_mask.sum() >= max(1, int(np.ceil(len(pixels_rgb) * outline_ratio))):
        dark_px = pixels_rgb[dark_mask]
        order = np.argsort(dark_px.astype(np.int32).sum(axis=1))
        return dark_px[order[len(order) // 3]]
    med = np.median(pixels_rgb, axis=0)
    dists = np.sum((pixels_rgb.astype(np.float32) - med) ** 2, axis=1)
    return pixels_rgb[int(np.argmin(dists))]


def depixelate_to_grid(rgba: np.ndarray, grid_params) -> np.ndarray:
    sx, ox, sy, oy = grid_params
    x0, y0, x1, y1 = bbox_of(rgba)
    pad = int(np.ceil(max(sx, sy)))
    sub_y0 = max(0, y0 - pad)
    sub_x0 = max(0, x0 - pad)
    sub = rgba[sub_y0:min(rgba.shape[0], y1 + pad + 1), sub_x0:min(rgba.shape[1], x1 + pad + 1)]
    sh, sw = sub.shape[:2]

    # Align phase relative to original rgba coordinates
    # Wait: estimate_grid_params computed ox/oy relative to max(0, x0-4)/max(0, y0-4)
    ref_x0 = max(0, x0 - 4)
    ref_y0 = max(0, y0 - 4)
    phase_x = (ox + (ref_x0 - sub_x0)) % sx
    phase_y = (oy + (ref_y0 - sub_y0)) % sy

    gx_starts = np.arange(phase_x, sw, sx)
    gy_starts = np.arange(phase_y, sh, sy)
    gw = max(1, len(gx_starts) - 1)
    gh = max(1, len(gy_starts) - 1)
    out = np.zeros((gh, gw, 4), dtype=np.uint8)

    for gy in range(gh):
        sy0 = int(round(gy_starts[gy]))
        sy1 = int(round(gy_starts[gy + 1]))
        if sy1 <= sy0:
            sy1 = sy0 + 1
        cy0 = sy0 + (1 if sy1 - sy0 >= 3 else 0)
        cy1 = sy1 - (1 if sy1 - sy0 >= 4 else 0)
        if cy1 <= cy0:
            cy0, cy1 = sy0, sy1

        for gx in range(gw):
            sx0 = int(round(gx_starts[gx]))
            sx1 = int(round(gx_starts[gx + 1]))
            if sx1 <= sx0:
                sx1 = sx0 + 1
            cx0 = sx0 + (1 if sx1 - sx0 >= 3 else 0)
            cx1 = sx1 - (1 if sx1 - sx0 >= 4 else 0)
            if cx1 <= cx0:
                cx0, cx1 = sx0, sx1

            block = sub[cy0:cy1, cx0:cx1]
            if block.size == 0:
                continue
            opaque = block[:, :, 3] > 0
            if float(opaque.sum()) / float(opaque.size) < 0.45:
                continue
            px = block[:, :, :3][opaque]
            out[gy, gx, :3] = pick_medoid_or_dark(px, outline_thresh=58, outline_ratio=0.35)
            out[gy, gx, 3] = 255

    out = remove_tiny_grid_specks(out, min_size=3)
    bx0, by0, bx1, by1 = bbox_of(out)
    return out[by0:by1 + 1, bx0:bx1 + 1]


def synth_walk_native(native_idle: np.ndarray) -> np.ndarray:
    """Synthesize a crisp alternating-stride WALK2 native frame from WALK1 when source WALK1/2 are static."""
    nh, nw = native_idle.shape[:2]
    out = np.zeros((nh + 2, nw + 4, 4), dtype=np.uint8)
    ox, oy = 2, 1  # padding so shifted feet/torso never clip

    waist_y = int(round(nh * 0.75))
    bot_alpha = native_idle[waist_y:, :, 3] > 0
    col_sums = bot_alpha.sum(axis=0)
    nz = np.where(col_sums > 0)[0]
    has_split_legs = False
    split_x = nw // 2
    if len(nz) >= 4:
        bx0, bx1 = int(nz[0]), int(nz[-1])
        mid_lo = bx0 + max(1, (bx1 - bx0) // 4)
        mid_hi = bx1 - max(1, (bx1 - bx0) // 4)
        if mid_hi > mid_lo:
            min_col = int(np.min(col_sums[mid_lo:mid_hi + 1]))
            split_x = int(mid_lo + np.argmin(col_sums[mid_lo:mid_hi + 1]))
            has_split_legs = min_col <= max(1, (nh - waist_y) // 4)

    if has_split_legs:
        for y in range(waist_y):
            for x in range(nw):
                if native_idle[y, x, 3] > 0:
                    out[oy + y + 1, ox + x - 1] = native_idle[y, x]
        for y in range(waist_y, nh):
            for x in range(split_x, nw):
                if native_idle[y, x, 3] > 0:
                    out[oy + y, ox + x + 2] = native_idle[y, x]
        for y in range(waist_y, nh):
            for x in range(split_x):
                if native_idle[y, x, 3] > 0:
                    out[oy + y - 1, ox + x - 2] = native_idle[y, x]
    else:
        # Solid base / long skirt (e.g. Candlemon, Sistermon Blanc): lean & bob upper body without carving base
        for y in range(waist_y):
            for x in range(nw):
                if native_idle[y, x, 3] > 0:
                    out[oy + y + 1, ox + x - 1] = native_idle[y, x]
        for y in range(waist_y, nh):
            for x in range(nw):
                if native_idle[y, x, 3] > 0:
                    out[oy + y, ox + x] = native_idle[y, x]

    out = remove_tiny_grid_specks(out, min_size=3)
    b = bbox_of(out)
    if b:
        out = out[b[1]:b[3] + 1, b[0]:b[2] + 1]
    return out


def fit_pixel_art(native: np.ndarray, scale: float) -> Image.Image:
    if scale >= 0.999:
        return Image.fromarray(native, mode="RGBA")

    sh, sw = native.shape[:2]
    tw = max(1, int(round(sw * scale)))
    th = max(1, int(round(sh * scale)))
    out = np.zeros((th, tw, 4), dtype=np.uint8)

    for ty in range(th):
        sy0 = max(0, min(sh - 1, int(np.floor(ty / scale))))
        sy1 = max(sy0 + 1, min(sh, int(np.ceil((ty + 1) / scale))))
        for tx in range(tw):
            sx0 = max(0, min(sw - 1, int(np.floor(tx / scale))))
            sx1 = max(sx0 + 1, min(sw, int(np.ceil((tx + 1) / scale))))
            win = native[sy0:sy1, sx0:sx1]
            opaque = win[:, :, 3] > 0
            if float(opaque.sum()) / float(opaque.size) < 0.40:
                continue
            px = win[:, :, :3][opaque]
            out[ty, tx, :3] = pick_medoid_or_dark(px, outline_thresh=65, outline_ratio=0.22)
            out[ty, tx, 3] = 255

    b = bbox_of(out)
    if b:
        out = out[b[1]:b[3] + 1, b[0]:b[2] + 1]
    return Image.fromarray(out, mode="RGBA")


def place_on_canvas(sprite: Image.Image, cw: int, ch: int, bottom_pad: int) -> Image.Image:
    canvas = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    sw, sh = sprite.size
    px = max(0, min(cw - sw, (cw - sw) // 2))
    py = max(0, min(ch - sh, (ch - bottom_pad) - sh))
    canvas.paste(sprite, (px, py), sprite)
    return canvas


def shift_sprite(canvas: Image.Image, dx: int = 0, dy: int = 0) -> Image.Image:
    cw, ch = canvas.size
    arr = np.array(canvas)
    ys, xs = np.where(arr[:, :, 3] > 0)
    out = np.zeros_like(arr)
    for y, x in zip(ys, xs):
        ny, nx = y + dy, x + dx
        if 0 <= ny < ch and 0 <= nx < cw:
            out[ny, nx] = arr[y, x]
    return Image.fromarray(out, mode="RGBA")


def apply_vpet_style(frames: list[Image.Image], mult: int) -> list[Image.Image]:
    """Apply retro Digimon Color V-Pet styling: flat cel-shading + chunky pure-black outline."""
    cw, ch = frames[0].size
    strip_arr = np.hstack([np.array(f) for f in frames])
    a = strip_arr[:, :, 3] > 0
    rgb = strip_arr[:, :, :3].astype(np.float32)

    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    mx = np.maximum(np.maximum(r, g), b)
    mn = np.minimum(np.minimum(r, g), b)
    luma = 0.299 * r + 0.587 * g + 0.114 * b
    sat = np.where(mx > 0, (mx - mn) / np.maximum(1.0, mx), 0.0)

    is_dark = a & (sat < 0.40) & ((mx < 75) | (luma < 60))
    is_fill = a & (~is_dark)

    # Boost saturation (x1.18) and contrast (x1.12 around 128) on interior fills, then octree cel quantize
    # (FASTOCTREE allocates buckets by color-space volume rather than area, preserving small vivid accents like green eyes / fireballs / pink mouths)
    if np.any(is_fill):
        fill_rgb = rgb.copy()
        gray = luma[:, :, None]
        fill_rgb = gray + (fill_rgb - gray) * 1.18
        fill_rgb = 128.0 + (fill_rgb - 128.0) * 1.12
        fill_rgb = np.clip(fill_rgb, 0, 255).astype(np.uint8)
        fill_only = np.empty_like(fill_rgb)
        fill_only[:, :] = np.round(fill_rgb[is_fill].mean(axis=0)).astype(np.uint8)
        fill_only[is_fill] = fill_rgb[is_fill]
        q_img = Image.fromarray(fill_only, mode="RGB").quantize(
            colors=28, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE
        ).convert("RGB")
        q_arr = np.array(q_img)
        rgb_out = np.zeros_like(strip_arr[:, :, :3])
        rgb_out[is_fill] = q_arr[is_fill]
    else:
        rgb_out = strip_arr[:, :, :3].copy()

    # Snap dark interior creases bolder/darker for gritty retro V-Pet look
    if np.any(is_dark):
        dark_rgb = np.clip(rgb * 0.45, 0, 255).astype(np.uint8)
        too_dark = mx < 40
        dark_rgb[too_dark] = 0
        rgb_out[is_dark] = dark_rgb[is_dark]

    styled = []
    for i in range(len(frames)):
        sub_rgb = rgb_out[:, i * cw:(i + 1) * cw, :].copy()
        sub_a = strip_arr[:, i * cw:(i + 1) * cw, 3].copy()
        opaque = sub_a > 0

        pad = np.pad(opaque, 1, mode="constant", constant_values=False)
        eroded = pad[:-2, 1:-1] & pad[2:, 1:-1] & pad[1:-1, :-2] & pad[1:-1, 2:]
        inner_shell = opaque & (~eroded)
        dilated = pad[:-2, 1:-1] | pad[2:, 1:-1] | pad[1:-1, :-2] | pad[1:-1, 2:]
        outer_halo = (~opaque) & dilated

        if mult >= 2:
            # 1px on existing outer silhouette + 1px outward = exact 2px pure #000000 (=4 screen px)
            sub_rgb[inner_shell] = 0
            sub_rgb[outer_halo] = 0
            sub_a[outer_halo] = 255
        else:
            # 1px on existing dark/colored border + 1px outward where body edge is very bright (>165 luma)
            b_luma = 0.299 * sub_rgb[:, :, 0] + 0.587 * sub_rgb[:, :, 1] + 0.114 * sub_rgb[:, :, 2]
            dark_edge = inner_shell & (b_luma < 165)
            light_edge = inner_shell & (b_luma >= 165)
            sub_rgb[dark_edge] = 0
            pad_le = np.pad(light_edge, 1, mode="constant", constant_values=False)
            dil_le = (~opaque) & (pad_le[:-2, 1:-1] | pad_le[2:, 1:-1] | pad_le[1:-1, :-2] | pad_le[1:-1, 2:])
            sub_rgb[dil_le] = 0
            sub_a[dil_le] = 255

        sub_rgb[sub_a == 0] = 0
        styled.append(Image.fromarray(np.dstack([sub_rgb, sub_a]), mode="RGBA"))
    return styled


def main():
    parser = argparse.ArgumentParser(description="Import 4x2 pixel-art sprite sheet losslessly into sprites/<species>/")
    parser.add_argument("sheet", help="Path to 4x2 sprite sheet PNG/WebP")
    parser.add_argument("--species", required=True, help="Target directory name under sprites/")
    parser.add_argument("--flip-x", action="store_true", help="Flip sprites horizontally (use if sheet faces right)")
    parser.add_argument("--flip-cells", default="", help="Comma-separated 0..7 cell indices to toggle horizontal flip")
    parser.add_argument("--bg", choices=["magenta", "green"], default="magenta", help="Background key color")
    parser.add_argument("--style", choices=["vpet", "raw"], default="vpet", help="Apply retro V-Pet outline & cel-shading style")
    parser.add_argument("--mult", type=int, choices=[1, 2, 3], default=None, help="Force canvas multiplier (1=54x48, 2=108x96, 3=162x144)")
    parser.add_argument("--synth-walk", action="store_true", help="Synthesize alternating-stride WALK2 frame from WALK1")
    parser.add_argument("--no-strip-sleep-extra", action="store_true", help="Keep secondary blobs like Zzz in SLEEP cell")
    parser.add_argument("--preview", help="Optional path to save an enlarged 15-frame preview PNG")
    args = parser.parse_args()

    flip_cells = {int(x.strip()) for x in args.flip_cells.split(",") if x.strip()}
    sheet_path = Path(args.sheet)
    cells = extract_cells(sheet_path, flip_x=args.flip_x, bg_mode=args.bg, strip_sleep_extra=not args.no_strip_sleep_extra, flip_cells=flip_cells)

    # Estimate native grid step from IDLE1 (cell 0), then snap all 8 cells cleanly
    grid_params = estimate_grid_params(cells[0])
    native_cells = [depixelate_to_grid(c, grid_params) for c in cells]
    if args.synth_walk:
        native_cells[1] = synth_walk_native(native_cells[0])
    nh0, nw0 = native_cells[0].shape[:2]
    max_nw = max(c.shape[1] for c in native_cells)
    max_nh = max(c.shape[0] for c in native_cells)

    if args.mult is not None:
        mult = args.mult
    elif max_nw <= 52 and max_nh <= 46:
        mult = 1
    elif max_nw <= 104 and max_nh <= 92:
        mult = 2
    elif max_nw <= 156 and max_nh <= 138:
        mult = 3
    else:
        mult = 2

    cw, ch = BASE_W * mult, BASE_H * mult
    bottom_pad = 1 * mult
    scale = min(1.0, (cw - 4 * mult) / max_nw, (ch - 3 * mult) / max_nh)
    fitted = [fit_pixel_art(c, scale) for c in native_cells]

    f_idle1 = place_on_canvas(fitted[0], cw, ch, bottom_pad)
    f_idle2 = place_on_canvas(fitted[1], cw, ch, bottom_pad)
    arr_i1 = np.array(f_idle1)
    arr_i2 = np.array(f_idle2)
    union_fg = (arr_i1[:, :, 3] > 0) | (arr_i2[:, :, 3] > 0)
    diff_fg = (arr_i1 != arr_i2).any(axis=2) & union_fg
    raw_stride_diff_pct = (100.0 * float(diff_fg.sum()) / float(max(1, union_fg.sum())))
    if np.array_equal(arr_i1, arr_i2):
        f_idle2 = shift_sprite(f_idle1, dy=1 * mult)

    f_happy = place_on_canvas(fitted[2], cw, ch, bottom_pad)
    f_angry = place_on_canvas(fitted[3], cw, ch, bottom_pad)
    f_atk1 = place_on_canvas(fitted[4], cw, ch, bottom_pad)
    f_atk2 = shift_sprite(f_atk1, dx=-1 * mult)
    f_eat1 = place_on_canvas(fitted[5], cw, ch, bottom_pad)
    f_eat2 = shift_sprite(f_eat1, dy=1 * mult)
    f_nope = f_angry.copy()
    f_nap1 = place_on_canvas(fitted[6], cw, ch, bottom_pad)
    f_nap2 = shift_sprite(f_nap1, dy=1 * mult)
    f_sick = place_on_canvas(fitted[7], cw, ch, bottom_pad)
    f_lose = shift_sprite(f_sick, dy=1 * mult)

    ordered = [
        f_idle1, f_idle2, f_happy, f_angry,
        f_atk1.copy(), f_atk2.copy(), f_atk1, f_atk2,
        f_eat1, f_eat2, f_nope, f_nap1, f_nap2, f_sick, f_lose,
    ]
    if args.style == "vpet":
        ordered = apply_vpet_style(ordered, mult)

    out_dir = ROOT_DIR / "sprites" / args.species
    out_dir.mkdir(parents=True, exist_ok=True)
    hashes = []
    for idx, frame in enumerate(ordered):
        arr = np.array(frame)
        assert frame.size == (cw, ch)
        assert frame.mode == "RGBA"
        uniq_a = set(np.unique(arr[:, :, 3]).tolist())
        assert uniq_a.issubset({0, 255}) and 255 in uniq_a
        r, g, b, a = arr[:, :, 0].astype(int), arr[:, :, 1].astype(int), arr[:, :, 2].astype(int), arr[:, :, 3]
        opaque = a > 0
        pad_op = np.pad(opaque, 1, mode="constant", constant_values=False)
        outer_rim = opaque & (~(pad_op[:-2, 1:-1] & pad_op[2:, 1:-1] & pad_op[1:-1, :-2] & pad_op[1:-1, 2:]))
        if args.bg == "green":
            leak = int(np.sum(outer_rim & (g - np.maximum(r, b) > 50) & (g > 140)))
        else:
            leak = int(np.sum(outer_rim & (np.minimum(r, b) - g > 50) & (r > 140) & (b > 140)))
        assert leak == 0, f"{args.species} frame {idx}: bg color leak={leak}"
        out_path = out_dir / f"{idx}.png"
        frame.save(out_path, format="PNG")
        hashes.append(hashlib.sha256(out_path.read_bytes()).hexdigest()[:12])

    assert hashes[0] != hashes[1], f"{args.species}: 0.png and 1.png must differ"

    arr0 = np.array(ordered[0])
    m = arr0[:, :, 3] > 0
    rgb0 = arr0[:, :, :3][m]
    mx = rgb0.max(axis=1)
    uniq_colors = len(set(map(tuple, rgb0.tolist())))
    dark45 = int((mx < 45).sum())

    if args.preview:
        zoom = max(1, 4 // mult)
        prev = Image.new("RGBA", (cw * zoom * len(ordered), ch * zoom), (32, 36, 44, 255))
        for i, f in enumerate(ordered):
            up = f.resize((cw * zoom, ch * zoom), Image.Resampling.NEAREST)
            prev.paste(up, (i * cw * zoom, 0), up)
        Path(args.preview).parent.mkdir(parents=True, exist_ok=True)
        prev.save(args.preview, format="PNG")

    stride_warn = " WARN_STATIC_WALK" if raw_stride_diff_pct < 4.0 else ""
    print(
        f"OK {args.species}: canvas={cw}x{ch} (mult={mult}) grid=({grid_params[0]:.2f},{grid_params[2]:.2f}) "
        f"native_idle1={nw0}x{nh0} max_native={max_nw}x{max_nh} scale={scale:.3f} "
        f"stride_diff={raw_stride_diff_pct:.1f}%{stride_warn} colors={uniq_colors} dark<45={dark45} "
        f"h0={hashes[0]} h1={hashes[1]}"
    )


if __name__ == "__main__":
    main()
