"""平滑化: visibility の低い点を欠損にし、短い欠損を線形補間してから平滑化する。

平滑化は 2026-12-16(ステップ5)から Butterworth の前後両方向(下の butterworth_filtfilt)が既定。
One Euro は比較用に残す(config の smoothing.method で切り替える)。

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


# ---------------------------------------------------------------------------
# Butterworth フィルタを前後両方向にかける(filtfilt)。2026-12-16 ステップ5で One Euro から切り替えた。
#
# 2次の Butterworth ローパス(通過域が平らで、遮断周波数より速い揺れを落とす)を、
#   1. 前向きにかける(位相が遅れる = 波形が後ろにずれる)
#   2. 結果を時間反転して、もう一度かける(逆向きに同じだけ遅れる)
# と、遅れが打ち消し合って 0 になる。撮影後にまとめて解析するので、未来のコマも使える。
# 2回かけるので実際の傾きは4次相当になり、-3dB になる周波数は指定した遮断周波数より少し低い(約 0.80 倍)。
#
# 係数は双一次変換(アナログのフィルタをデジタルに写す方法)で、遮断周波数がずれないよう事前に補正する:
#   ωc = tan(π fc / fs)、K = ωc²、N = 1 + √2 ωc + K
#   b = [K, 2K, K] / N、a = [1, 2(K − 1) / N, (1 − √2 ωc + K) / N]
# 端の扱いは scipy.signal.filtfilt の既定と同じ: 両端を点対称に 3 × 3 = 9 コマ延ばし、
# 初期状態を「最初の値がずっと続いていた」状態にしてからかける(端の立ち上がりの歪みを抑える)。
# ---------------------------------------------------------------------------


def butter2_lowpass(cutoff_hz: float, fs: float) -> tuple[np.ndarray, np.ndarray]:
    """2次 Butterworth ローパスの係数 (b, a)。fs はサンプリング周波数(Hz)。"""
    if not 0 < cutoff_hz < fs / 2:
        raise ValueError(f"遮断周波数は 0 より大きくナイキスト周波数 {fs / 2:.1f}Hz 未満にしてください: {cutoff_hz}")
    wc = math.tan(math.pi * cutoff_hz / fs)
    k = wc * wc
    s2 = math.sqrt(2.0)
    norm = 1.0 + s2 * wc + k
    b = np.array([k, 2 * k, k]) / norm
    a = np.array([1.0, 2 * (k - 1) / norm, (1 - s2 * wc + k) / norm])
    return b, a


def lfilter_zi(b: np.ndarray, a: np.ndarray) -> np.ndarray:
    """入力 1 が続いたときの定常状態(scipy.signal.lfilter_zi と同じ)。初期値 × この値を初期状態にする。"""
    m = len(a) - 1
    comp = np.zeros((m, m))
    comp[0, :] = -a[1:] / a[0]
    comp[1:, :-1] += np.eye(m - 1)
    return np.linalg.solve(np.eye(m) - comp.T, b[1:] - a[1:] * b[0])


def lfilter(b: np.ndarray, a: np.ndarray, x: np.ndarray, zi: np.ndarray) -> np.ndarray:
    """直接形 II 転置で IIR フィルタをかける(a[0] = 1 とする)。x: (n,)。"""
    z = np.array(zi, dtype=float, copy=True)
    m = len(z)
    y = np.empty(len(x))
    for i, xi in enumerate(x):
        yi = b[0] * xi + z[0]
        for j in range(m - 1):
            z[j] = b[j + 1] * xi + z[j + 1] - a[j + 1] * yi
        z[m - 1] = b[m] * xi - a[m] * yi
        y[i] = yi
    return y


def filtfilt(b: np.ndarray, a: np.ndarray, x: np.ndarray) -> np.ndarray:
    """前後両方向にフィルタをかける(遅れ 0)。x: 欠損のない (n,)。n が短いときは延ばす長さを縮める。"""
    x = np.asarray(x, dtype=float)
    n = len(x)
    if n < 2:
        return x.copy()
    pad = min(3 * max(len(a), len(b)), n - 1)
    ext = np.concatenate([2 * x[0] - x[pad:0:-1], x, 2 * x[-1] - x[-2 : -pad - 2 : -1]])
    zi = lfilter_zi(b, a)
    y = lfilter(b, a, ext, zi * ext[0])
    y = lfilter(b, a, y[::-1], zi * y[-1])[::-1]
    return y[pad : pad + n]


def _finite_runs(v: np.ndarray) -> list[tuple[int, int]]:
    """NaN でない値が続く区間 [i0, i1) の一覧。"""
    ok = np.isfinite(v).astype(np.int8)
    edges = np.flatnonzero(np.diff(np.concatenate([[0], ok, [0]])))
    return list(zip(edges[::2], edges[1::2]))


def butterworth_filtfilt(values: np.ndarray, t: np.ndarray, cutoff_hz: float) -> np.ndarray:
    """1次元の系列に 2次 Butterworth を前後両方向にかける。NaN で区切られた区間ごとにかける。

    サンプリング周波数は t(実時間、秒)の間隔の中央値から求める。コマ落ちで間隔が不ぞろいな区間は、
    等間隔に並べ直してからかけ、元の時刻に戻す(間隔が中央値の 1.5 倍を超えるところがあるとき)。
    """
    v = np.asarray(values, dtype=float)
    out = np.full_like(v, np.nan)
    t = np.asarray(t, dtype=float)
    dts = np.diff(t)
    dts = dts[dts > 0]
    if len(dts) == 0:
        return v.copy()
    dt = float(np.median(dts))
    b, a = butter2_lowpass(cutoff_hz, 1.0 / dt)
    for i0, i1 in _finite_runs(v):
        seg_t, seg_v = t[i0:i1], v[i0:i1]
        if i1 - i0 >= 2 and np.max(np.diff(seg_t)) > 1.5 * dt:
            grid = np.arange(seg_t[0], seg_t[-1] + dt / 2, dt)
            out[i0:i1] = np.interp(seg_t, grid, filtfilt(b, a, np.interp(grid, seg_t, seg_v)))
        else:
            out[i0:i1] = filtfilt(b, a, seg_v)
    return out


def smooth_series(values: np.ndarray, t: np.ndarray, cfg: dict) -> np.ndarray:
    """cfg["smoothing"]["method"] の方式で1次元の系列を平滑化する("butterworth" か "one_euro")。"""
    method = cfg["smoothing"]["method"]
    if method == "butterworth":
        return butterworth_filtfilt(values, t, cfg["smoothing"]["cutoff_hz"])
    if method == "one_euro":
        oe = cfg["one_euro"]
        return one_euro(values, t, oe["min_cutoff"], oe["beta"], oe["d_cutoff"])
    raise ValueError(f"平滑化の方式が不明です: {method}")


def clean_points(xy: np.ndarray, vis: np.ndarray, t: np.ndarray, cfg: dict, smooth: bool = True) -> np.ndarray:
    """欠損扱い → 線形補間 → (smooth なら)平滑化を、すべての点の x・y にかける。

    xy: (n, k, 2) ピクセル座標、vis: (n, k)、t: (n,) 実時間(秒)。cfg は config.CONFIG。
    平滑化の方式は cfg["smoothing"](既定は Butterworth の前後両方向)。
    """
    out = mask_low_visibility(xy, vis, cfg["visibility_min"])
    n, k, _ = out.shape
    for j in range(k):
        for d in range(2):
            s = interpolate_gaps(out[:, j, d], t, cfg["interp_max_gap_sec"])
            if smooth:
                s = smooth_series(s, t, cfg)
            out[:, j, d] = s
    return out
