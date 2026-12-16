"""時間合わせ: キーフレームで区間を揃え、区間の中を DTW(動的時間伸縮法)で対応づける(設計書「比較アルゴリズム設計」5.)。

DTW の考え方:
  2つの系列 a(n コマ)と b(m コマ)の、コマ同士の距離 d(i, j) を並べた表の左上から右下まで、
  右・下・右下にだけ進む道のうち、通った距離の合計が最小の道を探す。道が「a の i コマ目は b の j コマ目に当たる」
  という対応になる。テンポが部分的に速い・遅いずれを吸収できる。累積コストは
    D(i, j) = d(a_i, b_j) + min{ D(i−1, j), D(i, j−1), D(i−1, j−1) }
  で左上から順に埋め、右下から最小の向きをたどって道を戻す。
  道が極端に斜めにならないよう、対角線から離れすぎたマスは通らない(Sakoe-Chiba の帯)。

このアプリでの使い方:
  1. キーフレーム(足上げ最高点・足着地・リリース)の時刻は必ず対応させる(区間の端を固定)
  2. 区間の中だけ DTW で対応づける。区間の外は、隣のキーフレームから同じ速さで時刻をずらす
  3. 距離に使う系列は、区間ごとに平均を引いてから(自分と OBP の角度の系統的なずれを消して、形だけで対応づける)、
     お手本の系列の標準偏差で割る(膝の角度と体幹の傾きを同じ重みにする)
"""

from __future__ import annotations

import numpy as np


def dtw(a: np.ndarray, b: np.ndarray, band: int | None = None) -> tuple[float, list[tuple[int, int]]]:
    """a: (n, d)、b: (m, d) の DTW。戻り値は (合計の距離, 道 [(i, j), ...])。道は (0, 0) から (n−1, m−1) まで。

    band はマスが「対角線」(i を m の長さに伸ばした位置)から何コマまで離れてよいか。None なら制限しない。
    帯が狭すぎて右下に届かないときは、|n − m| を足して広げる。値に NaN があってはいけない。
    """
    a = np.asarray(a, dtype=float)
    b = np.asarray(b, dtype=float)
    if a.ndim == 1:
        a = a[:, None]
    if b.ndim == 1:
        b = b[:, None]
    if not (np.isfinite(a).all() and np.isfinite(b).all()):
        raise ValueError("DTW の系列に NaN があります(先に補間してください)")
    n, m = len(a), len(b)
    if n == 0 or m == 0:
        raise ValueError("DTW の系列が空です")
    cost = np.linalg.norm(a[:, None, :] - b[None, :, :], axis=2)
    allowed = np.ones((n, m), dtype=bool)
    if band is not None:
        w = band + abs(n - m)
        diag = np.arange(n) * ((m - 1) / (n - 1) if n > 1 else 0.0)
        allowed = np.abs(np.arange(m)[None, :] - diag[:, None]) <= w
    acc = np.full((n, m), np.inf)
    acc[0, 0] = cost[0, 0]
    for i in range(n):
        for j in range(m):
            if (i == 0 and j == 0) or not allowed[i, j]:
                continue
            best = min(
                acc[i - 1, j] if i > 0 else np.inf,
                acc[i, j - 1] if j > 0 else np.inf,
                acc[i - 1, j - 1] if i > 0 and j > 0 else np.inf,
            )
            acc[i, j] = cost[i, j] + best
    if not np.isfinite(acc[-1, -1]):
        raise ValueError("DTW の道が見つかりません(帯が狭すぎます)")
    # 右下から戻る(同点なら斜めを優先)
    i, j = n - 1, m - 1
    path = [(i, j)]
    while (i, j) != (0, 0):
        steps = []
        if i > 0 and j > 0:
            steps.append((acc[i - 1, j - 1], i - 1, j - 1))
        if i > 0:
            steps.append((acc[i - 1, j], i - 1, j))
        if j > 0:
            steps.append((acc[i, j - 1], i, j - 1))
        _, i, j = min(steps, key=lambda s: s[0])
        path.append((i, j))
    path.reverse()
    return float(acc[-1, -1]), path


def piecewise_time(t: np.ndarray, knots_src: list[float], knots_dst: list[float]) -> np.ndarray:
    """時刻 t(元の時間軸)を、キーフレームの時刻 knots_src → knots_dst を直線でつないだ写像で移す。

    キーフレームの間は直線で伸び縮みし、最初のキーフレームより前・最後より後は同じ速さ(傾き 1)でずらす。
    knots は昇順で、同じ数であること。
    """
    ks = np.asarray(knots_src, dtype=float)
    kd = np.asarray(knots_dst, dtype=float)
    if len(ks) != len(kd) or len(ks) == 0:
        raise ValueError("キーフレームの数が合いません")
    if np.any(np.diff(ks) <= 0) or np.any(np.diff(kd) <= 0):
        raise ValueError("キーフレームの時刻が昇順になっていません")
    t = np.asarray(t, dtype=float)
    out = np.interp(t, ks, kd) if len(ks) > 1 else t - ks[0] + kd[0]
    out = np.where(t < ks[0], t - ks[0] + kd[0], out)
    return np.where(t > ks[-1], t - ks[-1] + kd[-1], out)


def fill_nan(x: np.ndarray) -> np.ndarray:
    """(n, d) の NaN を、列ごとに前後の値で線形補間する(端は最寄りの値)。列が全部 NaN なら 0。"""
    x = np.array(x, dtype=float, copy=True)
    if x.ndim == 1:
        x = x[:, None]
    idx = np.arange(len(x))
    for k in range(x.shape[1]):
        ok = np.isfinite(x[:, k])
        if not ok.any():
            x[:, k] = 0.0
        elif not ok.all():
            x[:, k] = np.interp(idx, idx[ok], x[ok, k])
    return x


def segment_dtw(a: np.ndarray, knots_a: list[int], b: np.ndarray, knots_b: list[int], scale: np.ndarray,
                band_ratio: float | None) -> np.ndarray:
    """キーフレームで区切った区間ごとに DTW をかけ、a の各コマが b の何コマ目(小数)に当たるかを返す。

    a: (n, d) 自分の系列、b: (m, d) お手本の系列、knots_a・knots_b: キーフレームの添字(昇順、同じ数)。
    scale: (d,) 系列ごとに割る値。区間の外のコマは NaN(区間の外は piecewise_time で決める)。
    1つの a のコマに b のコマが複数対応したときは、その平均を取る(区間の端のキーフレームだけは knots_b に固定)。
    """
    a = fill_nan(a)
    b = fill_nan(b)
    out = np.full(len(a), np.nan)
    for (a0, a1), (b0, b1) in zip(zip(knots_a[:-1], knots_a[1:]), zip(knots_b[:-1], knots_b[1:])):
        sa = a[a0 : a1 + 1]
        sb = b[b0 : b1 + 1]
        sa = (sa - sa.mean(axis=0)) / scale
        sb = (sb - sb.mean(axis=0)) / scale
        band = None if band_ratio is None else max(1, int(round(band_ratio * max(len(sa), len(sb)))))
        _, path = dtw(sa, sb, band)
        sums = np.zeros(len(sa))
        counts = np.zeros(len(sa))
        for i, j in path:
            sums[i] += j
            counts[i] += 1
        seg = b0 + sums / counts
        seg[0], seg[-1] = b0, b1  # キーフレームは必ず対応させる(端で複数のコマに対応しても平均しない)
        out[a0 : a1 + 1] = seg
    return out
