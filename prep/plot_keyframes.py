"""2段目の JSON ごとに、キーフレーム検出に使う系列と検出結果(と正解)をグラフにする(ステップ3の確認用)。

使い方(prep フォルダで):
  .venv\\Scripts\\python plot_keyframes.py --motion pitching ..\\exports\\889.heavy.f*.pose.json --truth data\\truth\\889.csv

出力: prep/out/keyframes/<JSON の名前>.png(個人の動作データなのでコミットしない)
  上: 左膝・前足(足首とかかとの平均)の高さ(地面からの高さ、スケール比)
  中: 前足の速さ(スケール比/秒)
  下: 手首の速さ・右手首の前向きの速さ(スケール比/秒)
  縦線: 実線 = 自動検出、点線 = 正解
"""

from __future__ import annotations

import argparse
import glob
import warnings
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402

from config import CONFIG  # noqa: E402
from formlab import plots  # noqa: E402,F401  (日本語フォントの設定)
from formlab.evaluate import load_truth  # noqa: E402
from formlab.keyframes import detect_keyframes, velocity  # noqa: E402
from formlab.pose_io import L_ANKLE, L_HEEL, L_KNEE, L_WRIST, R_WRIST, load_stage2  # noqa: E402
from formlab.smoothing import clean_points  # noqa: E402

OUT_DIR = Path(__file__).parent / "out" / "keyframes"
COLORS = {"peak_knee": "tab:green", "foot_plant": "tab:purple", "release": "tab:red", "impact": "tab:red",
          "wrist_passes_head": "tab:orange"}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("json", nargs="+")
    ap.add_argument("--motion", choices=["pitching", "batting"], required=True)
    ap.add_argument("--hand", choices=["R", "L"], default="R", help="投げる手・打席(L は左投げ・左打ち)")
    ap.add_argument("--truth", type=Path)
    args = ap.parse_args()
    cfg = CONFIG
    sc = cfg["segment"]
    truth = load_truth(args.truth) if args.truth else []
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for path in sorted({Path(p) for pat in args.json for p in (glob.glob(pat) or [pat])}):
        pose = load_stage2(path, args.hand)
        fps = pose.fps_real
        lo = max(0, int(round(sc["stage2_before_sec"] * fps)) - sc["stage1_frame_step"])
        hi = min(pose.n, pose.n - int(round(sc["stage2_after_sec"] * fps)) + sc["stage1_frame_step"])
        kf = detect_keyframes(pose, args.motion, cfg, (lo, hi))
        xy = clean_points(pose.xy, pose.vis, pose.t_real, cfg, smooth=True)
        s, d, t, f = kf.scale, kf.direction, pose.t_real, pose.frame
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)
            ankle = np.nanmean(np.stack([xy[:, L_ANKLE], xy[:, L_HEEL]]), axis=0)
            ground = np.nanmax(ankle[:, 1])
            wr = np.nanmean(np.vstack([np.linalg.norm(velocity(xy[:, j], t), axis=1) for j in (L_WRIST, R_WRIST)]), axis=0)
        fig, ax = plt.subplots(3, 1, figsize=(14, 9), sharex=True)
        ax[0].plot(f, (ground - xy[:, L_KNEE, 1]) / s, label="左膝の高さ")
        ax[0].plot(f, (ground - ankle[:, 1]) / s, label="前足の高さ")
        ax[1].plot(f, np.linalg.norm(velocity(ankle, t), axis=1) / s, label="前足の速さ")
        ax[1].axhline(cfg["keyframes"]["foot_stop_speed"], color="gray", lw=0.8, ls=":")
        ax[2].plot(f, np.linalg.norm(velocity(xy[:, R_WRIST], t), axis=1) / s, label="右手首の速さ")
        ax[2].plot(f, velocity(xy[:, R_WRIST], t)[:, 0] * d / s, label="右手首の前向きの速さ")
        ax[2].plot(f, wr / s, label="両手首の速さの平均", lw=0.8)
        rep = None
        for tr in truth:
            if min(f[-1], tr.end) - max(f[0], tr.start) > 0:
                rep = tr
        for name, v in kf.as_dict().items():
            if v is not None:
                for a in ax:
                    a.axvline(v, color=COLORS[name], lw=1.2)
                ax[0].text(v, ax[0].get_ylim()[1], name, color=COLORS[name], fontsize=8, rotation=90, va="top")
        if rep:
            for name, v in rep.keyframes.items():
                if v is not None:
                    for a in ax:
                        a.axvline(v, color=COLORS[name], lw=1.2, ls="--")
        for a in ax:
            a.legend(loc="upper left", fontsize=8)
            a.grid(alpha=0.3)
        ax[2].set_xlabel("コマ番号")
        title = f"{path.name}  実線=自動検出" + (f"  点線=正解({rep.rep}球目)" if rep else "")
        fig.suptitle(title)
        fig.tight_layout()
        out = OUT_DIR / (path.name.removesuffix(".json") + ".png")
        fig.savefig(out, dpi=80)
        plt.close(fig)
        print(f"保存: {out}")


if __name__ == "__main__":
    main()
