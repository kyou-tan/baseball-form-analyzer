"""書き出した座標 JSON から、ステップ2のグラフを PNG で出す。

使い方(prep フォルダで):
  .venv\\Scripts\\python plot_angles.py ..\\exports\\889.lite.pose.json
  .venv\\Scripts\\python plot_angles.py ..\\exports\\889.lite.pose.json --start 10.2 --end 12.5 --frames 1234,1260,1290

  --start / --end  角度グラフの範囲(実時間 秒)。省略すると全体
  --frames         棒人間の図を描くコマ番号(画面のコマ番号と同じ)。省略すると範囲から等間隔に4つ
  --min-cutoff / --beta  One Euro Filter のパラメータを試すとき(既定は config.py)
  --direction      投球方向を指定する(1: 画像の右、-1: 左)。省略すると腰の動きから判定
  --plant          足着地のコマ番号(detect_events.py stage2 の foot_plant)。渡すとスケールと向きを設計書どおり
                   (構え〜足着地)に決める。省略すると範囲全体からの簡易版

出力: prep/out/<JSON の名前>/ に overview.png・angles.png・sticks.png(個人の動作データなのでコミットしない)
"""

from __future__ import annotations

import argparse
import copy
import json
from pathlib import Path

import matplotlib

matplotlib.use("Agg")

from config import CONFIG  # noqa: E402
from formlab.plots import analyze, plot_angles, plot_overview, plot_sticks, summary  # noqa: E402
from formlab.pose_io import load_pose  # noqa: E402

OUT_DIR = Path(__file__).parent / "out"


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("json", type=Path)
    ap.add_argument("--start", type=float)
    ap.add_argument("--end", type=float)
    ap.add_argument("--frames", type=str, default="")
    ap.add_argument("--min-cutoff", type=float)
    ap.add_argument("--beta", type=float)
    ap.add_argument("--direction", type=int, choices=[1, -1])
    ap.add_argument("--plant", type=int)
    ap.add_argument("--tag", type=str, default="", help="出力ファイル名に付ける印(パラメータ比較用)")
    args = ap.parse_args()

    cfg = copy.deepcopy(CONFIG)
    if args.min_cutoff is not None or args.beta is not None:
        cfg["smoothing"]["method"] = "one_euro"  # One Euro のパラメータを指定したときだけ One Euro で描く
    if args.min_cutoff is not None:
        cfg["one_euro"]["min_cutoff"] = args.min_cutoff
    if args.beta is not None:
        cfg["one_euro"]["beta"] = args.beta

    pose = load_pose(args.json)
    sm = cfg["smoothing"]
    pose.meta["_smoothing"] = (f"One Euro {cfg['one_euro']}" if sm["method"] == "one_euro"
                               else f"Butterworth 前後両方向 {sm['cutoff_hz']}Hz")
    out = OUT_DIR / args.json.name.removesuffix(".json")
    out.mkdir(parents=True, exist_ok=True)
    tag = f"_{args.tag}" if args.tag else ""

    a = analyze(pose, cfg, args.start, args.end, args.direction, args.plant)
    frames = [int(x) for x in args.frames.split(",") if x.strip()]
    if not frames:
        frames = [int(a.frame[int(len(a.frame) * q)]) for q in (0.2, 0.4, 0.6, 0.8)]

    print(json.dumps(summary(a, cfg["visibility_min"]), ensure_ascii=False, indent=2))
    if args.start is None and args.end is None:
        plot_overview(pose, cfg).savefig(out / "overview.png", dpi=110)
    plot_angles(a, frames).savefig(out / f"angles{tag}.png", dpi=110)
    plot_sticks(a, frames).savefig(out / f"sticks{tag}.png", dpi=110)
    print(f"出力: {out}")


if __name__ == "__main__":
    main()
