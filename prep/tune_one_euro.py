"""One Euro Filter のパラメータを、静止時のガタつきと動作中の遅れで比べる(ステップ2の調整用)。

使い方(prep フォルダで):
  .venv\\Scripts\\python tune_one_euro.py ..\\exports\\889.lite.pose.json --start 17.5 --end 21.5

指標(主な10点の x・y について計算し、中央値を出す):
  静止時の速さ  スケールを測った静止区間の、平滑化後の点の速さの中央値(px/秒)。小さいほどガタつきが少ない
  遅れ          動作中(範囲全体)の速度について、平滑化前と後の相互相関が最大になるずれ(ms)。小さいほど良い
  手首の速さの保持  右手首の速さの 95 パーセンタイル(平滑化後 ÷ 平滑化前)。1 に近いほど速い動きを残せている
"""

from __future__ import annotations

import argparse
import copy
import warnings
from pathlib import Path

import numpy as np

from config import CONFIG
from formlab.normalize import body_scale
from formlab.plots import KEY_POINTS
from formlab.pose_io import R_WRIST, load_pose
from formlab.smoothing import clean_points


def best_lag(a: np.ndarray, b: np.ndarray, max_lag: int) -> int:
    """b が a より何コマ遅れているか(相互相関が最大になるずれ)。NaN は 0 として扱う。"""
    a = np.nan_to_num(a - np.nanmean(a))
    b = np.nan_to_num(b - np.nanmean(b))
    scores = [np.dot(a[: len(a) - k], b[k:]) for k in range(max_lag + 1)]
    return int(np.argmax(scores))


def evaluate(xy, vis, t, cfg, quiet: tuple[int, int]) -> dict:
    raw = clean_points(xy, vis, t, cfg, smooth=False)
    sm = clean_points(xy, vis, t, cfg, smooth=True)
    dt = np.diff(t)
    keys = list(KEY_POINTS.values())
    q0, q1 = quiet
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        v_sm = np.diff(sm[:, keys], axis=0) / dt[:, None, None]
        v_raw = np.diff(raw[:, keys], axis=0) / dt[:, None, None]
        still = float(np.nanmedian(np.linalg.norm(v_sm[q0 : q1 - 1], axis=2)))
        still_raw = float(np.nanmedian(np.linalg.norm(v_raw[q0 : q1 - 1], axis=2)))
        lags = [best_lag(v_raw[:, j, d], v_sm[:, j, d], 40) for j in range(len(keys)) for d in range(2)]
        w_raw = np.linalg.norm(np.diff(raw[:, R_WRIST], axis=0), axis=1) / dt
        w_sm = np.linalg.norm(np.diff(sm[:, R_WRIST], axis=0), axis=1) / dt
        keep = float(np.nanpercentile(w_sm, 95) / np.nanpercentile(w_raw, 95))
    frame_ms = float(np.median(dt)) * 1000
    return {"still": still, "still_raw": still_raw, "lag_ms": float(np.median(lags)) * frame_ms, "keep": keep}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("json", type=Path)
    ap.add_argument("--start", type=float, required=True)
    ap.add_argument("--end", type=float, required=True)
    args = ap.parse_args()

    pose = load_pose(args.json)
    i0 = int(np.searchsorted(pose.t_real, args.start))
    i1 = int(np.searchsorted(pose.t_real, args.end, side="right"))
    xy, vis, t = pose.xy[i0:i1], pose.vis[i0:i1], pose.t_real[i0:i1]
    base = clean_points(xy, vis, t, CONFIG, smooth=False)
    _, quiet = body_scale(base, t, CONFIG["scale_window_sec"])

    print(f"{args.json.name} 実時間 {args.start}〜{args.end} 秒、静止区間 #{pose.frame[i0 + quiet[0]]}〜#{pose.frame[i0 + quiet[1] - 1]}")
    print(f"{'min_cutoff':>10} {'beta':>6} | {'静止時の速さ px/s':>16} {'遅れ ms':>8} {'手首の速さの保持':>14}")
    first = True
    for mc in [1.0, 2.0, 4.0, 8.0]:
        for beta in [0.0, 0.002, 0.005, 0.01, 0.02, 0.05]:
            cfg = copy.deepcopy(CONFIG)
            cfg["one_euro"].update(min_cutoff=mc, beta=beta)
            cfg["smoothing"]["method"] = "one_euro"
            r = evaluate(xy, vis, t, cfg, quiet)
            if first:
                print(f"{'(平滑化なし)':>17} | {r['still_raw']:16.1f} {0:8.1f} {1:14.2f}")
                first = False
            print(f"{mc:10.1f} {beta:6.3f} | {r['still']:16.1f} {r['lag_ms']:8.1f} {r['keep']:14.2f}")


if __name__ == "__main__":
    main()
