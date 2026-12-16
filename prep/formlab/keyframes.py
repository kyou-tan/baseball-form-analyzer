"""キーフレームの検出(2段解析の2段目)。1球分の全コマのデータから、足上げ最高点・足着地・リリース/インパクトを探す。

設計書「自動検出」の検出ルール(初期案):
  足上げ最高点 = 踏み出し足の膝が最も高くなる瞬間
  足着地       = 踏み出し足の足首・かかとの高さと速さが下がって止まる瞬間
  リリース     = 投げ腕の手首の前方向の速さが最大付近の瞬間
  インパクト   = 両手首の速さが最大付近の瞬間
                 → 2026-12-16 変更: 肩の見かけの幅が狭まった瞬間(下の 4.)。スイング中は手首を見失うため

探す順番(先に一番はっきりした山を見つけ、その前後を探す):
  1. 基準: 区間の中で手首の速さが最大のコマ(投球は右手首、打撃は両手首の平均)
  2. 足着地: 基準より前で、踏み出し足(左)の低い方の点(かかとかつま先)が「基準のときの高さ」近くまで下がり、
     止まった最初のコマ
     (基準のときには前足は着地しているので、その高さを地面の高さとみなす)
  3. 足上げ最高点: 足着地より前で、左膝が最も高いコマ
  4. リリース: 足着地の後で、右手首の前方向の速さが最大のコマ
     インパクト: 足着地の後で、両肩の見かけの幅(x の差)が最大になってから、その impact_shoulder_ratio 倍まで
     狭まったコマ。打者の胸側の真横から撮ると、構えでは両肩が広く見え、投手方向へ体が回るにつれて狭く見える。
     素振りでは手首が速すぎて推定で見失うことが多く(890)、手首の速さ最大は当てにならなかった
     タオルのシャドーピッチングの正解(手が頭より前に出た瞬間)と比べるため、
     「右手首が鼻より前に出た最初のコマ」も参考として出す

座標は平滑化した画像のピクセル座標(y は下が正)を使い、長さはスケール(構えの体幹長)で割る。
投球方向が画像の左なら x を反転してから使う(direction)。
"""

from __future__ import annotations

import warnings
from dataclasses import dataclass, field

import numpy as np

from .normalize import body_scale, hip_mid
from .pose_io import L_FOOT_INDEX, L_HEEL, L_KNEE, L_SHOULDER, L_WRIST, NOSE, R_SHOULDER, R_WRIST, PoseData
from .segment import moving_mean
from .smoothing import clean_points


@dataclass
class Keyframes:
    """1球のキーフレーム。値はコマ番号(見つからなければ None)。"""

    motion: str
    peak_knee: int | None = None
    foot_plant: int | None = None
    release: int | None = None
    impact: int | None = None
    # 参考: 右手首が鼻より前に出た最初のコマ(タオルのシャドーピッチングの正解の定義に近い)
    wrist_passes_head: int | None = None
    anchor: int | None = None  # 基準にした手首の速さが最大のコマ
    scale: float = float("nan")
    direction: int = 1
    notes: list[str] = field(default_factory=list)

    def as_dict(self) -> dict[str, int | None]:
        return {
            "peak_knee": self.peak_knee,
            "foot_plant": self.foot_plant,
            "release": self.release,
            "impact": self.impact,
            "wrist_passes_head": self.wrist_passes_head,
        }


def velocity(track: np.ndarray, t: np.ndarray) -> np.ndarray:
    """(n, 2) の軌跡の速度(中心差分、単位/秒)。端は片側差分。"""
    v = np.full_like(track, np.nan, dtype=float)
    if len(t) >= 3:
        v[1:-1] = (track[2:] - track[:-2]) / (t[2:] - t[:-2])[:, None]
    if len(t) >= 2:
        v[0] = (track[1] - track[0]) / (t[1] - t[0])
        v[-1] = (track[-1] - track[-2]) / (t[-1] - t[-2])
    return v


def lowest_point(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """(n, 2) の2点のうち、各コマで画像の下にある(y が大きい)方。片方が欠けたらもう片方、両方欠けたら NaN。"""
    ya = np.where(np.isnan(a[:, 1]), -np.inf, a[:, 1])
    yb = np.where(np.isnan(b[:, 1]), -np.inf, b[:, 1])
    return np.where((ya >= yb)[:, None], a, b)


def _nanargmax(x: np.ndarray, lo: int, hi: int) -> int | None:
    """x[lo:hi] の最大の位置(全体の添字)。全部 NaN なら None。"""
    lo, hi = max(lo, 0), min(hi, len(x))
    if hi <= lo or not np.isfinite(x[lo:hi]).any():
        return None
    return lo + int(np.nanargmax(x[lo:hi]))


def detect_keyframes(pose: PoseData, motion: str, cfg: dict, search: tuple[int, int] | None = None,
                     smooth: bool = True) -> Keyframes:
    """1球分のデータ(2段目の範囲)からキーフレームを検出する。

    motion は "pitching" か "batting"。search は基準(手首の速さ最大)を探す範囲(pose の添字、[lo, hi))。
    省略すると全体。smooth=False なら平滑化しない(OBP のようにフィルタ済みのデータ用)。
    """
    kc = cfg["keyframes"]
    t = pose.t_real
    n = pose.n
    kf = Keyframes(motion=motion)
    xy = clean_points(pose.xy, pose.vis, t, cfg, smooth=smooth)

    lo, hi = search if search else (0, n)
    # スケールは区間の最初(構え)から基準までの間で最も静かな 0.3 秒(設計書: 1球の開始直後)
    try:
        kf.scale, _ = body_scale(xy, t, cfg["scale_window_sec"], 0, hi)
    except ValueError:
        kf.notes.append("スケールが測れない")
        return kf
    sc = kf.scale

    # 1. 基準: 手首の速さが最大
    if motion == "pitching":
        wrists = [R_WRIST]
    elif motion == "batting":
        wrists = [L_WRIST, R_WRIST]
    else:
        raise ValueError(f"motion が不明です: {motion}")
    speeds = np.vstack([np.linalg.norm(velocity(xy[:, j], t), axis=1) for j in wrists])
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        wrist_speed = np.nanmean(speeds, axis=0)
    anchor = _nanargmax(wrist_speed, lo, hi)
    if anchor is None:
        kf.notes.append("手首の速さが求められない")
        return kf
    kf.anchor = int(pose.frame[anchor])

    # 向き: 区間の最初と基準の腰の中点の移動方向(設計書: 構え→足着地。足着地の前に要るので基準で代える)
    hm = hip_mid(xy)
    ok = np.flatnonzero(np.isfinite(hm[: anchor + 1, 0]))
    kf.direction = 1 if len(ok) < 2 or hm[ok[-1], 0] >= hm[ok[0], 0] else -1
    d = kf.direction

    # 2. 足着地: 基準より前で、左足の低い方の点が基準のときの高さの近くまで下がって止まった最初のコマ
    ankle = lowest_point(xy[:, L_HEEL], xy[:, L_FOOT_INDEX])  # かかととつま先のうち低い方
    ank_speed = np.linalg.norm(velocity(ankle, t), axis=1) / sc
    ank_speed = moving_mean(ank_speed, t, kc["foot_speed_smooth_sec"])
    k = int(round(kc["ground_ref_sec"] * pose.fps_real))
    ground_y = np.nanmedian(ankle[anchor : anchor + k + 1, 1]) if np.isfinite(ankle[anchor : anchor + k + 1, 1]).any() else np.nan
    first = max(0, anchor - int(round(kc["plant_search_sec"] * pose.fps_real)))
    plant = None
    if np.isfinite(ground_y):
        # 足が上がっている(地面から離れた)ところを過ぎてから探す
        lift_min = kc["foot_lifted_batting"] if motion == "batting" else kc["foot_lifted"]
        lifted = np.flatnonzero((ground_y - ankle[first:anchor, 1]) / sc > lift_min)
        start = first + int(lifted[0]) if len(lifted) else first
        for i in range(start, anchor + 1):
            near = (ground_y - ankle[i, 1]) / sc < kc["foot_ground_tol"]
            if near and ank_speed[i] < kc["foot_stop_speed"]:
                plant = i
                break
    if plant is None:
        kf.notes.append("足着地が見つからない")
    else:
        kf.foot_plant = int(pose.frame[plant])

    # 3. 足上げ最高点: 足着地(なければ基準)より前で、左膝が最も高い(y が最小)コマ
    end = plant if plant is not None else anchor
    knee_h = -xy[:, L_KNEE, 1]
    pk = _nanargmax(knee_h, end - int(round(kc["knee_search_sec"] * pose.fps_real)), end)
    if pk is not None:
        kf.peak_knee = int(pose.frame[pk])

    # 4. リリース / インパクト: 足着地の後で、手首の速さ(リリースは前方向)が最大
    after = plant if plant is not None else lo
    win_end = min(hi, after + int(round(kc["release_search_sec"] * pose.fps_real)) + 1)
    if motion == "pitching":
        vx = velocity(xy[:, R_WRIST], t)[:, 0] * d
        rel = _nanargmax(vx, after, win_end)
        if rel is not None:
            kf.release = int(pose.frame[rel])
        # 参考: 右手首が鼻より前(投球方向)に出た最初のコマ
        ahead = (xy[:, R_WRIST, 0] - xy[:, NOSE, 0]) * d
        for i in range(after, win_end):
            if ahead[i] > 0 and (i == 0 or not ahead[i - 1] > 0):
                kf.wrist_passes_head = int(pose.frame[i])
                break
    else:
        imp = shoulder_turn(xy, after, win_end, int(round(kc["impact_max_search_sec"] * pose.fps_real)),
                            kc["impact_shoulder_ratio"])
        if imp is None:
            kf.notes.append("インパクトが見つからない(肩の幅が狭まらない)")
        else:
            kf.impact = int(pose.frame[imp])
    return kf


def shoulder_turn(xy: np.ndarray, start: int, end: int, max_search: int, ratio: float) -> int | None:
    """[start, end) で、両肩の見かけの幅が最大になってから ratio 倍まで狭まったコマ(添字)。

    幅は左肩と右肩の x の差。符号は start 付近(最大を探す範囲の最初の 1/4)の幅の向きに揃える。
    最大は start から max_search コマの間で探す。
    2026-12-17 ステップ8: 符号を「最大を探す範囲全体の中央値」から「最初の 1/4 の中央値」に変えた。速いスイングでは
    範囲の後半で肩が投手側へ回りきって幅が負になり、全体の中央値が負になって符号を取り違えていた(OBP 677スイング中
    検出できたのは 135 → 変更後 667)
    ratio 倍をまたぐ前後2コマのうち、ratio 倍に近い方を返す。見つからなければ None。
    """
    w = xy[:, L_SHOULDER, 0] - xy[:, R_SHOULDER, 0]
    head = w[start : start + max_search]
    if not np.isfinite(head).any():
        return None
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        first = head[: max(1, len(head) // 4)]
        sign = 1.0 if np.isfinite(first).any() and np.nanmedian(first) >= 0 else (
            -1.0 if np.isfinite(first).any() else (1.0 if np.nanmedian(head) >= 0 else -1.0))
    w = w * sign
    m = _nanargmax(w, start, start + max_search)
    if m is None or not w[m] > 0:
        return None
    target = ratio * w[m]
    for i in range(m + 1, min(end, len(w))):
        if w[i] < target:
            prev = w[i - 1]
            return i - 1 if np.isfinite(prev) and abs(prev - target) <= abs(w[i] - target) else i
    return None
