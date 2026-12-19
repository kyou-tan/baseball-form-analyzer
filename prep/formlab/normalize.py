"""正規化: 両腰の中点を原点にし、スケール(構えの静止時の体幹長)で割り、投球方向を +x に揃える。

設計書「比較アルゴリズム設計」3. と「特徴量の計算式」のスケールの定義に従う。
  スケール = 最も動きが小さい 0.3 秒間の、両肩の中点〜両腰の中点の距離の中央値
本来は「1球の開始直後」で探すが、球の分割はステップ3で作る。それまでは渡した範囲の中で探す。

左右反転は x の符号だけを変え、左右の点の名前は入れ替えない(右投手を反対側から撮っても、
前足は左足のまま)。左投げの対応(名前の入れ替え)はステップ9。
"""

from __future__ import annotations

import warnings

import numpy as np

from .pose_io import L_HIP, L_SHOULDER, R_HIP, R_SHOULDER


def hip_mid(xy: np.ndarray) -> np.ndarray:
    """(n, 33, 2) → (n, 2) 両腰の中点。"""
    return (xy[:, L_HIP] + xy[:, R_HIP]) / 2


def shoulder_mid(xy: np.ndarray) -> np.ndarray:
    return (xy[:, L_SHOULDER] + xy[:, R_SHOULDER]) / 2


def trunk_length(xy: np.ndarray) -> np.ndarray:
    """(n,) 両肩の中点〜両腰の中点の距離。"""
    return np.linalg.norm(shoulder_mid(xy) - hip_mid(xy), axis=1)


def motion_energy(xy: np.ndarray, t: np.ndarray) -> np.ndarray:
    """(n,) 各コマの全身の動きの大きさ(点の速さの中央値、px/秒)。先頭のコマは NaN。"""
    v = np.full(len(t), np.nan)
    dt = np.diff(t)
    speed = np.linalg.norm(np.diff(xy, axis=0), axis=2) / dt[:, None]  # (n-1, 33)
    if speed.size:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)  # 人がいないコマは NaN のままでよい
            v[1:] = np.nanmedian(speed, axis=1)
    return v


def quietest_window(xy: np.ndarray, t: np.ndarray, window_sec: float, start: int = 0, end: int | None = None) -> tuple[int, int]:
    """[start, end) の中で、動きの大きさの平均が最も小さい window_sec の区間 [i0, i1)(コマ番号の添字)。

    欠損の多い区間(半分超が NaN)は選ばない。見つからなければ ValueError。
    """
    end = len(t) if end is None else end
    energy = motion_energy(xy, t)
    best, best_val = None, np.inf
    j = start
    for i in range(start, end):
        while j < end and t[j] - t[i] < window_sec:
            j += 1
        if t[j - 1] - t[i] < window_sec * 0.9 or j - i < 2:
            break  # 末尾で区間が足りない
        seg = energy[i + 1 : j]
        if np.isnan(seg).mean() > 0.5:
            continue
        val = np.nanmean(seg)
        if val < best_val:
            best, best_val = (i, j), val
    if best is None:
        raise ValueError("静止区間が見つかりません")
    return best


def body_scale(xy: np.ndarray, t: np.ndarray, window_sec: float, start: int = 0, end: int | None = None) -> tuple[float, tuple[int, int]]:
    """スケール(静止区間の体幹長の中央値、px)と、その区間。"""
    i0, i1 = quietest_window(xy, t, window_sec, start, end)
    scale = float(np.nanmedian(trunk_length(xy[i0:i1])))
    if not scale > 0:
        raise ValueError("体幹長が測れません")
    return scale, (i0, i1)


def facing_direction(xy: np.ndarray, i0: int, i1: int) -> int:
    """i0 → i1 で両腰の中点が +x へ動いたら +1、-x なら -1(設計書: 構え→足着地の腰の移動方向)。

    足着地の検出はステップ3。それまでは呼び出し側が区間を決める。
    """
    hm = hip_mid(xy)
    a, b = hm[i0, 0], hm[i1, 0]
    if np.isnan(a) or np.isnan(b):
        raise ValueError("腰の位置が欠けています")
    return 1 if b >= a else -1


def throw_direction(xy: np.ndarray, t: np.ndarray, end: int, sec: float) -> int | None:
    """投球方向: 足着地(添字 end)の sec 秒前から足着地までの腰の移動の向き。

    腰が見えないコマは、その前の見えるコマで代える(sec 秒前より前に見えるコマがなければ、最初に見えるコマから)。
    腰が2コマ以上見えなければ None。
    """
    ok = np.flatnonzero(~np.isnan(hip_mid(xy[: end + 1])[:, 0]))
    if len(ok) < 2:
        return None
    early = [i for i in ok[:-1] if t[i] <= t[end] - sec]
    return facing_direction(xy, early[-1] if early else ok[0], ok[-1])


def normalize(xy: np.ndarray, scale: float, direction: int = 1) -> np.ndarray:
    """両腰の中点を原点にしてスケールで割り、direction=-1 なら x を反転する。y は下が正のまま。"""
    out = (xy - hip_mid(xy)[:, None, :]) / scale
    out[..., 0] *= direction
    return out
