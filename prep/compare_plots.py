"""compare_reps.py --plots の図(prep/out/compare/ に PNG。個人の動作データなのでコミットしない)。

  angles.png  角度の時系列: お手本 20名の平均 ± 標準偏差(灰色の帯)、5名の平均(黒の点線)、自分の各球(色)。
              上の段はキーフレームだけで時間を合わせた場合、下の段はキーフレーム + DTW
  sticks.png  キーフレーム(足上げ最高点・足着地・リリース)の骨格: 自分の各球(色の実線)と5名の平均(黒の点線)
  z.png       指標ごとの標準化した差 z(±1 の内側が「差なし」)
"""

from __future__ import annotations

from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402

import formlab.plots  # noqa: E402,F401  日本語フォントの設定
from formlab.angles import angle_series  # noqa: E402
from formlab.compare import KEY_EVENTS  # noqa: E402
from formlab.obp import POINT_NAMES  # noqa: E402
from formlab.pose_io import (L_ANKLE, L_ELBOW, L_HIP, L_KNEE, L_SHOULDER, L_WRIST, R_ANKLE, R_ELBOW, R_HIP,  # noqa: E402
                             R_KNEE, R_SHOULDER, R_WRIST)

SERIES = [("front_knee_angle", "前足の膝角度(度)"), ("trunk_tilt", "体幹の前傾(度)"), ("elbow_angle", "肘角度(度・参考)")]
EVENT_JA = {"peak_knee_height": "足上げ最高点", "foot_plant": "足着地", "ball_release": "リリース"}
BONES = [(L_SHOULDER, R_SHOULDER), (L_HIP, R_HIP), (L_SHOULDER, L_HIP), (R_SHOULDER, R_HIP),
         (R_SHOULDER, R_ELBOW), (R_ELBOW, R_WRIST), (L_SHOULDER, L_ELBOW), (L_ELBOW, L_WRIST),
         (L_HIP, L_KNEE), (L_KNEE, L_ANKLE), (R_HIP, R_KNEE), (R_KNEE, R_ANKLE)]
assert all(a in POINT_NAMES and b in POINT_NAMES for a, b in BONES)


def plot_angles(out: Path, reps, aligns, mm) -> Path:
    fig, axes = plt.subplots(2, len(SERIES), figsize=(5 * len(SERIES), 7), sharex=True)
    for row, (attr, title) in enumerate([("t_keyframe", "キーフレームだけで時間合わせ"), ("t_dtw", "キーフレーム + DTW")]):
        for col, (key, label) in enumerate(SERIES):
            ax = axes[row, col]
            m, s = mm.band_mean[key], mm.band_sd[key]
            ax.fill_between(mm.t * 1000, m - s, m + s, color="0.85", label="お手本20名 平均±標準偏差")
            ax.plot(mm.t * 1000, mm.curves[key], "k--", lw=1.2, label="お手本5名の平均")
            for i, (r, al) in enumerate(zip(reps, aligns), 1):
                tt = getattr(al, attr)
                sel = (tt >= mm.t[0]) & (tt <= mm.t[-1])
                ax.plot(tt[sel] * 1000, angle_series(r.xy)[key][sel], color=f"C{i - 1}", lw=1.2, label=f"自分 {i}球目")
            for v in mm.knots:
                ax.axvline(v * 1000, color="0.5", lw=0.7, ls=":")
            ax.set_title(f"{label} / {title}", fontsize=10)
            if row == 1:
                ax.set_xlabel("時刻(ms、お手本の足着地 = 0)")
    axes[0, 0].legend(fontsize=7, loc="lower left")
    fig.tight_layout()
    path = out / "angles.png"
    fig.savefig(path, dpi=110)
    plt.close(fig)
    return path


def _draw(ax, xy, **kw):
    for a, b in BONES:
        ax.plot([xy[a, 0], xy[b, 0]], [xy[a, 1], xy[b, 1]], **kw)
        kw.pop("label", None)


def plot_sticks(out: Path, reps, mm) -> Path:
    fig, axes = plt.subplots(1, 3, figsize=(13, 5))
    for ax, (k, ev) in zip(axes, enumerate(KEY_EVENTS)):
        j = int(round((mm.knots[k] - mm.t[0]) / (mm.t[1] - mm.t[0])))
        _draw(ax, mm.xy[j], color="k", ls="--", lw=1.6, label="お手本5名の平均")
        for i, r in enumerate(reps, 1):
            idx = r.index.get(ev)
            if idx is not None:
                _draw(ax, r.xy[idx], color=f"C{i - 1}", lw=1.0, alpha=0.8, label=f"自分 {i}球目")
        ax.set_title(f"{EVENT_JA[ev]}(右が投球方向)", fontsize=10)
        ax.set_aspect("equal")
        ax.invert_yaxis()
        ax.grid(alpha=0.3)
    axes[0].legend(fontsize=7, loc="upper left")
    fig.tight_layout()
    path = out / "sticks.png"
    fig.savefig(path, dpi=110)
    plt.close(fig)
    return path


def plot_z(out: Path, comps, cfg) -> Path:
    fig, ax = plt.subplots(figsize=(8, 0.45 * len(comps) + 1))
    labels = [c.label + ("(参考)" if c.mode == "reference" else "") for c in comps][::-1]
    z = np.array([c.z for c in comps][::-1])
    colors = ["C3" if c.rankable and not c.no_diff else ("0.6" if c.mode == "reference" else "C0") for c in comps][::-1]
    ax.barh(range(len(z)), np.nan_to_num(z), color=colors)
    lim = cfg["compare"]["no_diff_z"]
    ax.axvspan(-lim, lim, color="0.9", zorder=0)
    ax.axvline(0, color="k", lw=0.8)
    ax.set_yticks(range(len(z)), labels, fontsize=8)
    ax.set_xlabel("標準化した差 z(自分 − お手本の平均)÷ お手本20名の標準偏差。灰色 = 差なし、赤 = まず見るべき点の候補")
    fig.tight_layout()
    path = out / "z.png"
    fig.savefig(path, dpi=110)
    plt.close(fig)
    return path


def plot_all(out: Path, reps, aligns, mm, comps, cfg) -> list[Path]:
    return [plot_angles(out, reps, aligns, mm), plot_sticks(out, reps, mm), plot_z(out, comps, cfg)]
