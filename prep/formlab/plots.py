"""ステップ2のグラフ(スクリプト plot_angles.py とノートブックで共用)。"""

from __future__ import annotations

from dataclasses import dataclass

import matplotlib.pyplot as plt
import numpy as np

from .angles import angle_series
from .normalize import body_scale, facing_direction, motion_energy, normalize
from .pose_io import L_ANKLE, L_HIP, L_KNEE, L_SHOULDER, NOSE, R_ANKLE, R_ELBOW, R_HIP, R_SHOULDER, R_WRIST, PoseData
from .smoothing import clean_points

# 日本語の見出し用(Windows に入っているフォントを順に試す)
plt.rcParams["font.family"] = ["Yu Gothic", "Meiryo", "MS Gothic", "sans-serif"]
plt.rcParams["axes.unicode_minus"] = False

# 骨格の線(顔は鼻だけ)
BONES = [
    (11, 12), (11, 13), (13, 15), (12, 14), (14, 16),
    (11, 23), (12, 24), (23, 24),
    (23, 25), (25, 27), (27, 29), (29, 31), (27, 31),
    (24, 26), (26, 28), (28, 30), (30, 32), (28, 32),
]
KEY_POINTS = {"鼻": NOSE, "左肩": L_SHOULDER, "右肩": R_SHOULDER, "右肘": R_ELBOW, "右手首": R_WRIST,
              "左腰": L_HIP, "右腰": R_HIP, "左膝": L_KNEE, "左足首": L_ANKLE, "右足首": R_ANKLE}
SERIES_LABELS = {
    "front_knee_angle": ("前足の膝角度", "度"),
    "trunk_tilt": ("体幹の前傾(投球方向が正)", "度"),
    "elbow_angle": ("肘角度(参考)", "度"),
    "elbow_height": ("肘の高さ(参考、肩より下が正)", "スケール比"),
}


@dataclass
class Analysis:
    """1つの範囲を、平滑化なし・ありの両方で正規化した結果。"""

    pose: PoseData
    sl: slice  # 範囲(PoseData の添字)
    t: np.ndarray  # 実時間(秒)
    frame: np.ndarray
    scale: float
    scale_window: tuple[int, int]  # 範囲内の添字
    direction: int
    raw: np.ndarray  # 欠損扱い+補間だけ(正規化済み)
    smooth: np.ndarray  # + 平滑化(正規化済み)
    series_raw: dict
    series_smooth: dict
    smooth_px: np.ndarray | None = None  # 平滑化したピクセル座標(正規化の前。頭の移動量の計算用)


def analyze(
    pose: PoseData,
    cfg: dict,
    start_sec: float | None = None,
    end_sec: float | None = None,
    direction: int | None = None,
    plant_frame: int | None = None,
) -> Analysis:
    """範囲 [start_sec, end_sec](実時間)を、平滑化 → スケール → 正規化 → 角度まで計算する。

    plant_frame(足着地のコマ番号。detect_keyframes の結果など)を渡すと設計書どおりにする:
      スケール = 範囲の始め(1球の開始直後の構え)〜足着地の間で最も静かな区間の体幹長
      向き     = 範囲の始め(構え)→ 足着地 の両腰の中点の移動方向
    渡さないときは簡易版(スケールは範囲全体で探し、向きは範囲の最初と最後で決める)。
    """
    t_all = pose.t_real
    i0 = 0 if start_sec is None else int(np.searchsorted(t_all, start_sec))
    i1 = pose.n if end_sec is None else int(np.searchsorted(t_all, end_sec, side="right"))
    sl = slice(i0, i1)
    t = t_all[sl]
    frame = pose.frame[sl]
    xy, vis = pose.xy[sl], pose.vis[sl]
    raw_px = clean_points(xy, vis, t, cfg, smooth=False)
    smooth_px = clean_points(xy, vis, t, cfg, smooth=True)
    plant = None
    if plant_frame is not None:
        plant = int(np.searchsorted(frame, plant_frame))
        if not (0 < plant < len(frame)) or frame[plant] != plant_frame:
            raise ValueError(f"足着地 #{plant_frame} が範囲 #{frame[0]}〜#{frame[-1]} の中にありません")
    scale, win = body_scale(smooth_px, t, cfg["scale_window_sec"], 0, plant)
    if direction is None:
        valid = np.flatnonzero(~np.isnan(smooth_px[:, L_HIP, 0]) & ~np.isnan(smooth_px[:, R_HIP, 0]))
        if plant is None:
            direction = facing_direction(smooth_px, valid[0], valid[-1])
        else:
            before = valid[valid <= plant]
            if len(before) < 2:
                raise ValueError("足着地より前に腰の位置がありません")
            direction = facing_direction(smooth_px, before[0], before[-1])
    raw = normalize(raw_px, scale, direction)
    smooth = normalize(smooth_px, scale, direction)
    return Analysis(pose, sl, t, frame, scale, win, direction, raw, smooth, angle_series(raw), angle_series(smooth),
                    smooth_px)


def summary(a: Analysis, vis_min: float) -> dict:
    p = a.pose
    det = p.detected[a.sl]
    vis = p.vis[a.sl]
    return {
        "コマ数": int(len(a.t)),
        "範囲(コマ)": f"#{a.frame[0]}〜#{a.frame[-1]}",
        "範囲(実時間 秒)": f"{a.t[0]:.3f}〜{a.t[-1]:.3f}",
        "人を検出できたコマ": f"{det.mean() * 100:.1f}%",
        "取りこぼし": len([m for m in p.meta.get("missing_frames", []) if a.frame[0] <= m <= a.frame[-1]]),
        f"visibility<{vis_min} の割合(検出できたコマ)": {
            k: f"{(vis[det, j] < vis_min).mean() * 100:.1f}%" for k, j in KEY_POINTS.items()
        },
        "スケール(体幹長 px)": round(a.scale, 1),
        "スケールを測った区間": f"#{a.frame[a.scale_window[0]]}〜#{a.frame[a.scale_window[1] - 1]}",
        "投球方向": "画像の右" if a.direction == 1 else "画像の左(x を反転)",
    }


def plot_overview(pose: PoseData, cfg: dict):
    """動画全体: 検出の有無、主な点の visibility、右手首の速さ(1球の場所を探す目安)。"""
    t = pose.t_real
    xy = clean_points(pose.xy, pose.vis, t, cfg, smooth=True)
    speed = np.full(pose.n, np.nan)
    speed[1:] = np.linalg.norm(np.diff(xy[:, R_WRIST], axis=0), axis=1) / np.diff(t)
    fig, ax = plt.subplots(3, 1, figsize=(14, 7), sharex=True)
    ax[0].fill_between(t, pose.detected.astype(float), step="mid", alpha=0.5)
    ax[0].set_ylabel("人を検出")
    ax[0].set_yticks([0, 1])
    for k in ["右手首", "右肘", "左膝", "左足首"]:
        ax[1].plot(t, pose.vis[:, KEY_POINTS[k]], lw=0.6, label=k)
    ax[1].axhline(cfg["visibility_min"], color="k", ls="--", lw=0.8)
    ax[1].set_ylabel("visibility")
    ax[1].legend(loc="lower right", ncol=4, fontsize=8)
    ax[2].plot(t, speed, lw=0.6, color="C3", label="右手首")
    ax[2].plot(t, motion_energy(xy, t), lw=0.6, color="C0", label="全身(点の速さの中央値)")
    ax[2].set_ylabel("速さ(px/秒)")
    ax[2].set_xlabel("実時間(秒)")
    ax[2].legend(loc="upper right", fontsize=8)
    ax[2].set_yscale("symlog", linthresh=100)
    fig.suptitle(f"{pose.meta['source']['file_name']} 全体({pose.meta['pose']['model']})")
    fig.tight_layout()
    return fig


def plot_angles(a: Analysis, marks: list[int] | None = None):
    """角度の時系列: 平滑化なし(灰色)と平滑化後(色)。marks のコマに縦線。"""
    fig, ax = plt.subplots(len(SERIES_LABELS), 1, figsize=(14, 10), sharex=True)
    for k, (key, (label, unit)) in enumerate(SERIES_LABELS.items()):
        ax[k].plot(a.t, a.series_raw[key], color="0.6", lw=0.8, label="平滑化なし")
        ax[k].plot(a.t, a.series_smooth[key], color=f"C{k}", lw=1.4, label="平滑化")
        ax[k].set_ylabel(f"{label}\n({unit})", fontsize=9)
        ax[k].grid(alpha=0.3)
        for m in marks or []:
            j = np.searchsorted(a.frame, m)
            if 0 <= j < len(a.t):
                ax[k].axvline(a.t[j], color="k", ls=":", lw=0.8)
    ax[0].legend(loc="upper right", fontsize=8)
    w0, w1 = a.scale_window
    ax[0].axvspan(a.t[w0], a.t[w1 - 1], color="C2", alpha=0.15)
    ax[-1].set_xlabel("実時間(秒)  ※緑の帯: スケールを測った静止区間、点線: 棒人間の図のコマ")
    oe = a.pose.meta.get("_smoothing", "")
    fig.suptitle(f"{a.pose.meta['source']['file_name']} #{a.frame[0]}〜#{a.frame[-1]}  平滑化 {oe}")
    fig.tight_layout()
    return fig


def plot_sticks(a: Analysis, frames: list[int]):
    """指定したコマの棒人間(正規化・平滑化後)に、計算した角度を書き込む。動画のコマと見比べる用。"""
    frames = [f for f in frames if a.frame[0] <= f <= a.frame[-1]]
    n = max(1, len(frames))
    fig, axs = plt.subplots(1, n, figsize=(4.2 * n, 5), squeeze=False)
    for ax, f in zip(axs[0], frames):
        j = int(np.searchsorted(a.frame, f))
        p = a.smooth[j]
        for b0, b1 in BONES:
            ax.plot(p[[b0, b1], 0], p[[b0, b1], 1], color="C0" if b0 % 2 else "C3", lw=2)
        ax.plot(*p[NOSE], "ko", ms=4)
        for idx in (L_KNEE, R_ELBOW):
            ax.plot(*p[idx], "o", color="C1", ms=6)
        s = {k: v[j] for k, v in a.series_smooth.items()}
        ax.set_title(
            f"#{f}(実時間 {a.t[j]:.3f} 秒)\n膝 {s['front_knee_angle']:.0f}° 前傾 {s['trunk_tilt']:.0f}° 肘 {s['elbow_angle']:.0f}°",
            fontsize=10,
        )
        ax.set_aspect("equal")
        ax.invert_yaxis()  # y は下が正なので、画面と同じ向きにする
        ax.grid(alpha=0.3)
        ax.set_xlabel("x(投球方向 →)")
    fig.suptitle("赤: 体の右側、青: 左側、オレンジ: 左膝・右肘")
    fig.tight_layout()
    return fig
