"""自動検出したキーフレームの前後のコマを並べた確認用の画像(コンタクトシート)を作る(ステップ3の正解づくり)。

利用者は画像を見て「正しいコマはどれか」を記号(A〜I)で答える。どれでもなければ「前」「後」「なし」。
真ん中(E)が自動検出のコマ。コマの間隔は STEP コマ(120fps で 3コマ = 25ms)。

使い方(prep フォルダで):
  .venv\\Scripts\\python make_review_sheets.py --video C:\\Users\\<名前>\\Downloads\\889.mp4 --motion pitching ..\\exports\\889.heavy.f*.pose.json

出力: prep/out/review/<動画名>/ に 球ごと・キーフレームごとの PNG(個人の動作データなのでコミットしない)
コマの取り出しは ffmpeg(PC に入っているもの)。コマ番号 #i は MP4 の表示順で i 番目(0 始まり)のコマ = 検証画面の「コマ #」。
"""

from __future__ import annotations

import argparse
import glob
import subprocess
import tempfile
from pathlib import Path

import matplotlib

matplotlib.use("Agg")

import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402

from config import CONFIG  # noqa: E402
from detect_events import load_range_first  # noqa: E402
from formlab.keyframes import detect_keyframes  # noqa: E402
from formlab.pose_io import load_stage2  # noqa: E402

plt.rcParams["font.family"] = ["Yu Gothic", "Meiryo", "MS Gothic", "sans-serif"]

OUT_DIR = Path(__file__).parent / "out" / "review"
STEP = 3  # コマの間隔
HALF = 4  # 前後に何枚ずつ(合計 2*HALF+1 = 9枚)
LABELS = "ABCDEFGHI"
KIND_JA = {"peak_knee": "足上げ最高点", "foot_plant": "足着地", "release": "リリース", "impact": "インパクト"}
KIND_HINT = {
    "peak_knee": "左膝が一番高いコマ",
    "foot_plant": "踏み出した左足が地面に着いた最初のコマ",
    "release": "投げ腕の手が頭より前(投球方向)に出た最初のコマ",
    "impact": "バットがミートする位置に来たコマ",
}


def frame_times(video: Path) -> np.ndarray:
    """各コマの表示時刻(秒、表示順)。"""
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0", str(video)],
        capture_output=True, text=True, check=True,
    ).stdout
    return np.sort(np.array([float(x) for x in out.split() if x.strip()]))


def extract(video: Path, times: np.ndarray, frames: list[int], workdir: Path) -> dict[int, Path]:
    """指定したコマを PNG で取り出す(時刻で選ぶ)。"""
    expr = "+".join(f"lt(abs(t-{times[f]:.6f})\\,0.002)" for f in frames)
    t0 = max(0.0, times[min(frames)] - 1.0)
    pattern = workdir / "f%03d.png"
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-ss", f"{t0:.3f}", "-i", str(video), "-copyts",
         "-vf", f"select='{expr}'", "-fps_mode", "passthrough", str(pattern)],
        check=True,
    )
    files = sorted(workdir.glob("f*.png"))
    if len(files) != len(frames):
        raise RuntimeError(f"コマの取り出しに失敗しました(欲しい {len(frames)} 枚、取れた {len(files)} 枚)")
    out = {f: p for f, p in zip(sorted(frames), files)}
    return out


def crop_box(pose, frames: list[int], pad: float = 0.35) -> tuple[int, int, int, int]:
    """コマ群の骨格をすべて囲む枠(px)。上下左右に pad の割合の余白。"""
    idx = [int(np.searchsorted(pose.frame, f)) for f in frames if pose.frame[0] <= f <= pose.frame[-1]]
    pts = pose.xy[idx].reshape(-1, 2)
    pts = pts[np.isfinite(pts).all(axis=1)]
    x0, y0 = pts.min(axis=0)
    x1, y1 = pts.max(axis=0)
    w, h = x1 - x0, y1 - y0
    side = max(w, h * 0.8)
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    hw, hh = side * (0.5 + pad), max(h, side / 0.8) * (0.5 + pad) * 0.8
    return (max(0, int(cx - hw)), max(0, int(cy - hh)), min(pose.width, int(cx + hw)), min(pose.height, int(cy + hh)))


def make_sheet(video: Path, times: np.ndarray, pose, center: int, title: str, hint: str, out: Path) -> None:
    frames = [center + (k - HALF) * STEP for k in range(2 * HALF + 1)]
    frames = [f for f in frames if 0 <= f < len(times)]
    box = crop_box(pose, frames)
    with tempfile.TemporaryDirectory() as td:
        files = extract(video, times, frames, Path(td))
        fig, axs = plt.subplots(3, 3, figsize=(9, 11))
        for ax, (k, f) in zip(axs.flat, enumerate(frames)):
            img = plt.imread(files[f])
            x0, y0, x1, y1 = box
            ax.imshow(img[y0:y1, x0:x1])
            mark = "  ←自動" if f == center else ""
            ax.set_title(f"{LABELS[k]}  #{f}{mark}", fontsize=13, color="C3" if f == center else "k")
            ax.set_xticks([])
            ax.set_yticks([])
        for ax in list(axs.flat)[len(frames):]:
            ax.axis("off")
    fig.suptitle(f"{title}\n正解: {hint}\n(コマの間隔 {STEP}コマ = {STEP / pose.fps_real * 1000:.0f}ms)", fontsize=13)
    fig.tight_layout()
    out.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out, dpi=80)
    plt.close(fig)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("json", type=Path, nargs="+", help="2段目の範囲ごとの JSON(ワイルドカード可)")
    ap.add_argument("--video", type=Path, required=True)
    ap.add_argument("--motion", choices=["pitching", "batting"], required=True)
    ap.add_argument("--hand", choices=["R", "L"], default="R", help="投げる手・打席(L は左投げ・左打ち)")
    ap.add_argument("--only", type=str, default="", help="作るキーフレームを絞る(例: foot_plant,release)")
    ap.add_argument("--reps", type=str, default="", help="作る球を絞る(例: 1,2)")
    args = ap.parse_args()

    sc = CONFIG["segment"]
    paths = sorted({Path(p) for pat in args.json for p in (glob.glob(str(pat)) or [str(pat)])}, key=load_range_first)
    times = frame_times(args.video)
    kinds = ["peak_knee", "foot_plant", "release"] if args.motion == "pitching" else ["peak_knee", "foot_plant", "impact"]
    if args.only:
        kinds = [k for k in kinds if k in args.only.split(",")]
    reps = {int(x) for x in args.reps.split(",") if x.strip()}
    out_dir = OUT_DIR / args.video.stem
    for rep, path in enumerate(paths, start=1):
        if reps and rep not in reps:
            continue
        pose = load_stage2(path, args.hand)
        fps = pose.fps_real
        step1 = sc["stage1_frame_step"]
        lo = max(0, int(round(sc["stage2_before_sec"] * fps)) - step1)
        hi = min(pose.n, pose.n - int(round(sc["stage2_after_sec"] * fps)) + step1)
        kf = detect_keyframes(pose, args.motion, CONFIG, (lo, hi))
        for kind in kinds:
            center = getattr(kf, kind)
            if center is None:
                print(f"{rep}球目 {KIND_JA[kind]}: 自動検出なし(画像は作らない)")
                continue
            out = out_dir / f"{args.video.stem}_{rep}_{kind}.png"
            make_sheet(args.video, times, pose, center, f"{args.video.stem} {rep}球目 {KIND_JA[kind]}", KIND_HINT[kind], out)
            print(f"{rep}球目 {KIND_JA[kind]}: 自動 #{center} → {out}")


if __name__ == "__main__":
    main()
