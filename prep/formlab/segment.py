"""1球(1スイング)ずつの分割(2段解析の1段目)。

設計書「自動検出」: 手首の速さが大きく跳ね上がる区間を1球の候補とし、前後の静止区間で区切る。
判定の初期値: 右手首の速さがその動画の中央値の5倍を超える区間を候補とし、0.5秒以上の静止で区切る。

1段目は動画全体を間引いて(実時間10fps相当)lite で推定したデータを想定する。処理の流れ:
  1. visibility の低い点を欠損にし、短い欠損を補間する(平滑化はしない。間引いたデータに One Euro は合わない)
  2. 手首の軌跡から単発の飛び(A→B→A 型。左右の取り違えなど)を取り除く
  3. 速さ(px/秒)を短い移動平均でならし、「動き」の系列にする
  4. 「静止区間」= 動きが「中央値 × quiet_factor」未満の状態が still_sec 以上続くところ。
     手首は visibility が低く短く欠けやすいので、still_sec 未満の短い欠け(NaN)ははさんでもよい
     (ただし静止のコマが still_min_quiet_ratio 以上を占めること)。still_sec 以上の欠けは「見失い」とする
  5. 動きが「中央値 × active_factor」を超えたところ(山)を候補にし、その前後の静止区間で区切る。
     同じ静止区間の間にある山は1球にまとめる
  6. 前後に静止区間がない候補(動画の端、人や手首を still_sec 以上見失った区間に接する)、山が低い候補、
     体の大きさ(体幹長)が動画全体の中央値から大きく違う候補(カメラに近づく・離れる歩き)を外す。
     見失った区間は、その前後を別の候補に分ける区切りとして扱う。見失った区間の向こうに、動きなしで
     静止区間が続くときだけ、静止の区切りとみなす(投げ終わりに手首を見失うことがあるため)
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .normalize import trunk_length
from .pose_io import PoseData
from .smoothing import clean_points


@dataclass
class Segment:
    """1球の候補。添字は渡したデータ(間引いたコマ列)の添字、frame はコマ番号。"""

    i0: int  # 開始(前の静止区間が終わった位置)
    i1: int  # 終了(後の静止区間が始まる位置)
    peak: int  # 動きが最大の位置
    start_frame: int
    end_frame: int
    peak_frame: int
    start_t: float  # 実時間(秒)
    end_t: float
    peak_ratio: float  # 動きの最大値 ÷ 中央値
    accepted: bool
    reason: str  # 外した理由(採用なら "")


def despike(track: np.ndarray, jump: float) -> np.ndarray:
    """(n, 2) の軌跡から、前後の点から jump より大きく飛んで、すぐ元の近くに戻る点を NaN にする。

    A→B→A 型(|AB| > jump かつ |BC| > jump かつ |AC| < 0.5 × min(|AB|, |BC|))の B を外す。
    本当の速い動き(A→B→C と進む)は |AC| が大きいので外さない。
    """
    out = np.array(track, dtype=float, copy=True)
    for i in range(1, len(track) - 1):
        a, b, c = track[i - 1], track[i], track[i + 1]
        if np.isnan(a).any() or np.isnan(b).any() or np.isnan(c).any():
            continue
        dab = float(np.linalg.norm(b - a))
        dbc = float(np.linalg.norm(c - b))
        dac = float(np.linalg.norm(c - a))
        if dab > jump and dbc > jump and dac < 0.5 * min(dab, dbc):
            out[i] = np.nan
    return out


def speed(track: np.ndarray, t: np.ndarray) -> np.ndarray:
    """(n, 2) の軌跡の速さ(単位/秒)。i 番目は i−1 → i の速さ。先頭は NaN。"""
    v = np.full(len(t), np.nan)
    if len(t) > 1:
        v[1:] = np.linalg.norm(np.diff(track, axis=0), axis=1) / np.diff(t)
    return v


def moving_mean(x: np.ndarray, t: np.ndarray, window_sec: float) -> np.ndarray:
    """前後 window_sec/2 の範囲の平均(NaN は除く)。範囲の半分以上が NaN なら NaN。"""
    out = np.full(len(x), np.nan)
    h = window_sec / 2
    lo = np.searchsorted(t, t - h - 1e-9, side="left")
    hi = np.searchsorted(t, t + h + 1e-9, side="right")
    for i in range(len(x)):
        w = x[lo[i] : hi[i]]
        ok = ~np.isnan(w)
        if ok.any() and ok.sum() * 2 >= len(w):
            out[i] = w[ok].mean()
    return out


def activity(pose: PoseData, cfg: dict, points: list[int]) -> np.ndarray:
    """分割に使う「動き」の系列(px/秒)。points の各点の速さ(飛びを除き、移動平均でならす)の平均。

    どれかの点が欠けたコマは、残りの点の平均にする。全部欠けたら NaN。
    """
    sc = cfg["segment"]
    t = pose.t_real
    xy = clean_points(pose.xy[:, points], pose.vis[:, points], t, cfg, smooth=False)
    acts = []
    for k in range(len(points)):
        # 飛びの判定の大きさは画像の高さに対する比で決める(人の大きさが分かる前に使うため)
        track = despike(xy[:, k], sc["despike_jump"] * pose.height)
        acts.append(moving_mean(speed(track, t), t, sc["smooth_sec"]))
    a = np.vstack(acts)
    ok = ~np.isnan(a)
    out = np.full(len(t), np.nan)
    has = ok.any(axis=0)
    out[has] = np.nansum(a[:, has], axis=0) / ok[:, has].sum(axis=0)
    return out


def still_runs(t: np.ndarray, quiet: np.ndarray, still_sec: float) -> list[tuple[int, int]]:
    """quiet が続く区間のうち、長さ(最初と最後のコマの時刻の差)が still_sec 以上のもの [(a, b)](両端を含む)。"""
    runs: list[tuple[int, int]] = []
    i, n = 0, len(t)
    while i < n:
        if not quiet[i]:
            i += 1
            continue
        j = i
        while j + 1 < n and quiet[j + 1]:
            j += 1
        if t[j] - t[i] >= still_sec - 1e-9:
            runs.append((i, j))
        i = j + 1
    return runs


def find_segments(t: np.ndarray, act: np.ndarray, frame: np.ndarray, cfg: dict,
                  size: np.ndarray | None = None) -> tuple[list[Segment], float]:
    """動きの系列から1球の候補を見つける。(候補のリスト(外したものも含む), 動きの中央値) を返す。

    size は各コマの体の大きさ(体幹長)。渡すと、区間の中央値が動画全体の中央値の
    1/size_ratio_max〜size_ratio_max 倍に入らない候補を外す。
    """
    sc = cfg["segment"]
    med = float(np.nanmedian(act)) if np.isfinite(act).any() else float("nan")
    if not med > 0:
        return [], med
    active = act > sc["active_factor"] * med
    quiet = act < sc["quiet_factor"] * med  # NaN(人を見失った)は静止とみなさない
    n = len(t)
    # 区切り: (開始, 終了, 種類)。種類は still(静止区間)・lost(見失い)・edge(動画の端)
    missing = np.isnan(act)
    lost = still_runs(t, missing, sc["still_sec"])
    long_missing = np.zeros(n, dtype=bool)
    for a, b in lost:
        long_missing[a : b + 1] = True
    bridged = quiet | (missing & ~long_missing)  # 短い欠けは静止の続きとみなす
    stills = [(a, b) for a, b in still_runs(t, bridged, sc["still_sec"]) if quiet[a : b + 1].mean() >= sc["still_min_quiet_ratio"]]
    bounds = [(-1, -1, "edge"), *sorted([(a, b, "still") for a, b in stills] + [(a, b, "lost") for a, b in lost]), (n, n, "edge")]

    def settled(k: int, step: int) -> str:
        """区切り bounds[k] が静止として使えるか。見失いでも、その向こうに動きなしで静止区間が続けば静止とみなす。"""
        kind = bounds[k][2]
        if kind != "lost":
            return kind
        j = k + step
        if 0 <= j < len(bounds) and bounds[j][2] == "still":
            lo, hi = (bounds[k][1] + 1, bounds[j][0]) if step > 0 else (bounds[j][1] + 1, bounds[k][0])
            if not active[lo:hi].any():
                return "still"
        return "lost"

    # 区切りと区切りの間(隙間)ごとに、動きの大きいところがあれば1つの候補にする
    segs: list[Segment] = []
    for k in range(len(bounds) - 1):
        i0, i1 = bounds[k][1] + 1, bounds[k + 1][0] - 1
        if i1 < i0 or not active[i0 : i1 + 1].any():
            continue
        peak = i0 + int(np.nanargmax(act[i0 : i1 + 1]))
        ratio = float(act[peak] / med)
        prev_kind, next_kind = settled(k, -1), settled(k + 1, +1)
        # 投げ終わって止まらないまま動画が終わっても、山から動画の終わりまで十分あれば1球とみなす
        # (2026-12-17 ステップ6。見失ったまま終わる場合は lost なので対象外)
        if next_kind == "edge" and t[n - 1] - t[peak] >= sc["end_edge_min_tail_sec"] - 1e-9:
            next_kind = "still"
        if prev_kind != "still":
            reason = "前に静止区間がない(" + ("動画の始め" if prev_kind == "edge" else "見失った区間の後") + ")"
        elif next_kind != "still":
            reason = "後に静止区間がない(" + ("動画の終わり" if next_kind == "edge" else "見失った区間の前") + ")"
        elif ratio < sc["min_peak_factor"]:
            reason = f"山が低い(中央値の{ratio:.1f}倍)"
        else:
            reason = ""
        if not reason and size is not None and np.isfinite(size[i0 : i1 + 1]).any():
            rel = float(np.nanmedian(size[i0 : i1 + 1]) / np.nanmedian(size))
            if not 1 / sc["size_ratio_max"] <= rel <= sc["size_ratio_max"]:
                reason = f"体の大きさが違う(動画全体の{rel:.2f}倍。カメラに近づく・離れる動き)"
        segs.append(
            Segment(
                i0=i0, i1=i1, peak=peak,
                start_frame=int(frame[i0]), end_frame=int(frame[i1]), peak_frame=int(frame[peak]),
                start_t=float(t[i0]), end_t=float(t[i1]), peak_ratio=ratio,
                accepted=reason == "", reason=reason,
            )
        )
    return segs, med


def segment_pose(pose: PoseData, cfg: dict, points: list[int]) -> tuple[list[Segment], float, np.ndarray]:
    """PoseData から1球の候補を見つける。(候補, 動きの中央値, 動きの系列)。"""
    act = activity(pose, cfg, points)
    xy = clean_points(pose.xy, pose.vis, pose.t_real, cfg, smooth=False)
    segs, med = find_segments(pose.t_real, act, pose.frame, cfg, trunk_length(xy))
    return segs, med, act


def stage2_range(seg: Segment, fps_real: float, frame_count: int, cfg: dict) -> tuple[int, int]:
    """2段目で全コマ推定する範囲(コマ番号、両端を含む)。設計書: 分割した区間の前1.0秒・後0.5秒(実時間)。

    fps_real は撮影fps。コマ番号は実時間 1/fps_real 秒ごとに1つ進むので、秒数 × fps_real がコマ数になる。
    """
    sc = cfg["segment"]
    first = max(0, seg.start_frame - int(round(sc["stage2_before_sec"] * fps_real)))
    last = min(frame_count - 1, seg.end_frame + int(round(sc["stage2_after_sec"] * fps_real)))
    return first, last
