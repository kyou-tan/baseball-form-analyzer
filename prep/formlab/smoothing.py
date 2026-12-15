"""平滑化: visibility の低い点を欠損にし、短い欠損を線形補間してから One Euro Filter をかける。

One Euro Filter(Casiez ら 2012)は、動きが遅いときは強く、速いときは弱くかかるローパスフィルタ。
  カットオフ周波数 fc = min_cutoff + beta × |速さ(平滑化した微分)|
  α = 1 / (1 + τ/Δt)、τ = 1 / (2π fc)
  x̂_i = α x_i + (1 − α) x̂_{i−1}
静止している構えでは手ぶれのようなガタつきを抑え、腕の振りのような速い動きでは遅れを小さくできる。
時間は実時間(秒)で渡す。スロー動画のファイル時刻を使うと周波数が 4 倍ずれる。
"""

from __future__ import annotations

import math

import numpy as np


def mask_low_visibility(xy: np.ndarray, vis: np.ndarray, vis_min: float) -> np.ndarray:
    """visibility < vis_min の点を NaN にした座標を返す。xy: (n, k, 2)、vis: (n, k)。"""
    out = np.array(xy, dtype=float, copy=True)
    out[vis < vis_min] = np.nan
    return out


def interpolate_gaps(values: np.ndarray, t: np.ndarray, max_gap_sec: float) -> np.ndarray:
    """1次元の系列の NaN を線形補間する。

    前後の有効な値の時刻の差が max_gap_sec 以下の欠損だけを埋める。
    先頭・末尾の欠損と、長い欠損は NaN のまま残す(推定の誤りを長い直線でごまかさないため)。
    """
    v = np.array(values, dtype=float, copy=True)
    valid = ~np.isnan(v)
    idx = np.flatnonzero(valid)
    if len(idx) < 2:
        return v
    for a, b in zip(idx[:-1], idx[1:]):
        if b - a > 1 and t[b] - t[a] <= max_gap_sec + 1e-12:
            v[a + 1 : b] = np.interp(t[a + 1 : b], [t[a], t[b]], [v[a], v[b]])
    return v


def _alpha(cutoff: float, dt: float) -> float:
    tau = 1.0 / (2.0 * math.pi * cutoff)
    return 1.0 / (1.0 + tau / dt)


def one_euro(values: np.ndarray, t: np.ndarray, min_cutoff: float = 1.0, beta: float = 0.0, d_cutoff: float = 1.0) -> np.ndarray:
    """1次元の系列に One Euro Filter をかける。NaN のところでフィルタを初期化し直す。"""
    x = np.asarray(values, dtype=float)
    out = np.full_like(x, np.nan)
    prev_x = prev_dx = prev_t = None
    for i in range(len(x)):
        if np.isnan(x[i]):
            prev_x = None
            continue
        if prev_x is None:
            out[i] = prev_x = x[i]
            prev_dx = 0.0
            prev_t = t[i]
            continue
        dt = t[i] - prev_t
        if dt <= 0:
            out[i] = prev_x
            continue
        dx = (x[i] - prev_x) / dt
        a_d = _alpha(d_cutoff, dt)
        dx_hat = a_d * dx + (1 - a_d) * prev_dx
        cutoff = min_cutoff + beta * abs(dx_hat)
        a = _alpha(cutoff, dt)
        x_hat = a * x[i] + (1 - a) * prev_x
        out[i] = prev_x = x_hat
        prev_dx = dx_hat
        prev_t = t[i]
    return out


def clean_points(xy: np.ndarray, vis: np.ndarray, t: np.ndarray, cfg: dict, smooth: bool = True) -> np.ndarray:
    """欠損扱い → 線形補間 → (smooth なら)One Euro Filter を、すべての点の x・y にかける。

    xy: (n, k, 2) ピクセル座標、vis: (n, k)、t: (n,) 実時間(秒)。cfg は config.CONFIG。
    """
    out = mask_low_visibility(xy, vis, cfg["visibility_min"])
    oe = cfg["one_euro"]
    n, k, _ = out.shape
    for j in range(k):
        for d in range(2):
            s = interpolate_gaps(out[:, j, d], t, cfg["interp_max_gap_sec"])
            if smooth:
                s = one_euro(s, t, oe["min_cutoff"], oe["beta"], oe["d_cutoff"])
            out[:, j, d] = s
    return out
