"""平滑化の方式・遮断周波数を比べる(ステップ5)。

使い方(prep フォルダで):
  .venv\\Scripts\\python tune_smoothing.py

比べること(設定ごとに1行):
  1. キーフレームの採点(ステップ3の正解): 889 投球 5球・890 素振り 3スイング。基準内の数と差の最大(ms)
  2. 自分の 889 の5球の特徴量のばらつき(標準偏差)。ガタつきが残ると大きくなる
  3. 静止時の点の速さ(px/秒、構えの最も静かな 0.3 秒の中央値)。ガタつきの大きさ
  4. OBP(選手ごとの代表球 100球)に同じ平滑化をかけたときの特徴量の変化(中央値)。
     OBP はもとから滑らか(20Hz フィルタ済み)なので、変化が大きいほど本当の動きを削っている

出力は画面だけ(個人の動作データなのでファイルには残さない)。
"""

from __future__ import annotations

import copy
import glob
import warnings
from pathlib import Path

import numpy as np

from config import CONFIG
from formlab import obp
from formlab.evaluate import load_truth, score_keyframes
from formlab.features import PITCHING_FEATURES
from formlab.keyframes import detect_keyframes
from formlab.pose_io import L_ANKLE, L_HIP, L_KNEE, L_SHOULDER, R_HIP, R_SHOULDER, load_pose
from formlab.rep import analyze_rep, stage2_search
from formlab.smoothing import clean_points
from formlab.normalize import body_scale

PREP = Path(__file__).resolve().parent
EXPORTS = PREP.parent / "exports"
TRUTH = PREP / "data" / "truth"
VIDEOS = {
    "889": ("pitching", sorted(glob.glob(str(EXPORTS / "889.heavy.f*.pose.json")))),
    # 890 の #3924〜#4476 は分割で外した範囲(progress.md)
    "890": ("batting", [p for p in sorted(glob.glob(str(EXPORTS / "890.heavy.f*.pose.json"))) if "f3924-" not in p]),
}
STILL_POINTS = [L_SHOULDER, R_SHOULDER, L_HIP, R_HIP, L_KNEE, L_ANKLE]
SETTINGS: list[tuple[str, dict]] = [
    ("平滑化なし", {"method": None}),
    ("One Euro(今まで)", {"method": "one_euro"}),
    *[(f"Butterworth {fc}Hz", {"method": "butterworth", "cutoff_hz": float(fc)}) for fc in (6, 8, 10, 12, 15, 20)],
]


def make_cfg(setting: dict) -> tuple[dict, bool]:
    cfg = copy.deepcopy(CONFIG)
    if setting["method"] is None:
        return cfg, False
    cfg["smoothing"].update(setting)
    return cfg, True


def keyframe_score(cfg: dict, smooth: bool, poses: dict) -> dict[str, tuple[int, int, float]]:
    """キーフレームの種類 → (基準内の数, 採点した数, 差の最大 ms)。"""
    out = {}
    for video, (motion, plist) in poses.items():
        truth = load_truth(TRUTH / f"{video}.csv")
        found = {}
        fps = None
        for pose in plist:
            fps = pose.fps_real
            kf = detect_keyframes(pose, motion, cfg, stage2_search(pose, cfg), smooth=smooth)
            ov = [(min(pose.frame[-1], tr.end) - max(pose.frame[0], tr.start), tr.rep) for tr in truth]
            best = max(ov)
            if best[0] > 0:
                found[best[1]] = kf.as_dict()
        ev = cfg["evaluate"]
        sc = score_keyframes(found, truth, fps, ev["keyframe_tol_ms"], ev["keyframe_strict_ms"])
        for name, rows in sc.rows.items():
            n, ok, _, _ = sc.summary(name)
            ms = [abs(d) / fps * 1000 for *_, d in rows if d is not None]
            out[f"{video}:{name}"] = (ok, n, max(ms) if len(ms) == n else float("inf"))
    return out


def own_spread(cfg: dict, smooth: bool, plist: list) -> tuple[dict[str, float], float]:
    """889 の各球の特徴量の標準偏差と、静止時の点の速さ(px/秒)。"""
    if not smooth:
        cfg = copy.deepcopy(cfg)
        cfg["smoothing"]["method"] = "butterworth"
        cfg["smoothing"]["cutoff_hz"] = 59.0  # ナイキスト(60Hz)の手前 = ほぼかけない(analyze_rep は平滑化前提のため)
    feats = {k: [] for k in PITCHING_FEATURES}
    still = []
    for pose in plist:
        r = analyze_rep(pose, cfg)
        for k in feats:
            feats[k].append(r.features[k])
        xy = clean_points(pose.xy, pose.vis, pose.t_real, cfg, smooth=True)
        _, (q0, q1) = body_scale(xy, pose.t_real, cfg["scale_window_sec"], 0, r.index["foot_plant"])
        v = np.diff(xy[q0:q1, STILL_POINTS], axis=0) / np.diff(pose.t_real[q0:q1])[:, None, None]
        still.append(np.nanmedian(np.linalg.norm(v, axis=2)))
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        return {k: float(np.nanstd(v, ddof=1)) for k, v in feats.items()}, float(np.median(still))


def obp_change(cfg: dict, smooth: bool, reps: list) -> dict[str, float]:
    """OBP の代表球に平滑化をかけたときの特徴量の変化(中央値の絶対値)。"""
    if not smooth:
        return {k: 0.0 for k in PITCHING_FEATURES}
    diffs = {k: [] for k in PITCHING_FEATURES}
    for p, base in reps:
        pp = obp.prepare_pitch(p, cfg, smooth=True)
        for k in diffs:
            diffs[k].append(pp.features[k] - base.features[k])
    return {k: float(np.nanmedian(np.abs(v))) for k, v in diffs.items()}


def main() -> None:
    poses = {v: (m, [load_pose(p) for p in plist]) for v, (m, plist) in VIDEOS.items()}
    pitches = obp.load_pitches(PREP / "data" / "raw" / "obp")
    reps = []
    for _user, ps in obp.group_by_user(pitches).items():
        rp = obp.representative(ps, CONFIG["obp"]["foot_plant_event"])
        reps.append((rp, obp.prepare_pitch(rp, CONFIG, smooth=False)))
    print(f"OBP の代表球 {len(reps)} 球、889 {len(poses['889'][1])} 球、890 {len(poses['890'][1])} スイング\n")

    show = ["stride_length@foot_plant", "front_knee_angle@foot_plant", "front_knee_extension",
            "trunk_tilt@ball_release", "foot_plant_to_release_ms", "elbow_angle@foot_plant"]
    short = {"stride_length@foot_plant": "踏幅", "front_knee_angle@foot_plant": "膝@着",
             "front_knee_extension": "膝伸び", "trunk_tilt@ball_release": "前傾@離",
             "foot_plant_to_release_ms": "着→離ms", "elbow_angle@foot_plant": "肘@着"}
    rows = []
    for label, setting in SETTINGS:
        cfg, smooth = make_cfg(setting)
        rows.append((label, keyframe_score(cfg, smooth, poses), *own_spread(cfg, smooth, poses["889"][1]),
                     obp_change(cfg, smooth, reps)))

    print("1. キーフレームの採点(基準内/採点数、差の最大 ms。基準 ±66.7ms)")
    names = list(rows[0][1].keys())
    print(f"{'':20}" + "".join(f"{n:>22}" for n in names))
    for label, ks, *_ in rows:
        print(f"{label:20}" + "".join(f"{f'{ks[n][0]}/{ks[n][1]} {ks[n][2]:5.1f}':>22}" for n in names))

    print("\n2. 自分の 889 の5球の特徴量の標準偏差(小さいほど再現よく測れている)と、3. 静止時の点の速さ(px/秒)")
    print(f"{'':20}" + "".join(f"{short[k]:>9}" for k in show) + f"{'静止速さ':>10}")
    for label, _, sd, still, _ in rows:
        print(f"{label:20}" + "".join(f"{sd[k]:9.2f}" for k in show) + f"{still:10.1f}")

    print("\n4. OBP の代表球に同じ平滑化をかけたときの特徴量の変化(中央値の絶対値。小さいほど本当の動きを保つ)")
    print(f"{'':20}" + "".join(f"{short[k]:>9}" for k in show))
    for label, *_, ch in rows:
        print(f"{label:20}" + "".join(f"{ch[k]:9.2f}" for k in show))


if __name__ == "__main__":
    main()
