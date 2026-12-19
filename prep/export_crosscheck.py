"""TS への移植(ステップ6)の突き合わせ用に、Python の計算結果を JSON に書き出す。

使い方(prep フォルダで):
  .venv\\Scripts\\python export_crosscheck.py
  → ..\\exports\\crosscheck\\expected.json(個人の動作データから計算した値なので exports/ に置く。コミットしない)
  → web で npm test を実行すると src/analysis/crosscheck.test.ts がこの値と TS の計算結果を比べる
    (ファイルがなければそのテストは飛ばす)

使う動画の JSON: exports/ の 889・890 の 1段目(*.lite.s12)と 2段目(*.heavy.f*。890 の f3924-4476 は除く)。
2コマごとに推定した2段目(*.heavy.s2.f*。2026-12-19 からのアプリの方式)があれば、補間してからの解析も書き出す。
体格はダミー(1.80m・80kg)。利用者の身長・体重は使わない。打撃(890)の比較は compare_batting(ステップ8)。
"""

from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np

from config import CONFIG
from formlab.compare import (align_rep, compare_features, load_player, mean_motion, phase_differences, rank_by_body,
                             reference_stats, top_items)
from formlab.keyframes import detect_keyframes
from formlab.motions import get_motion
from formlab.pose_io import L_KNEE, R_WRIST, load_pose, load_stage2
from formlab.rep import analyze_rep, stage2_search
from formlab.rotation3d import NO_REFERENCE_DIFF
from formlab.segment import segment_pose, stage2_range
from formlab.smoothing import clean_points

ROOT = Path(__file__).resolve().parent.parent
EXPORTS = ROOT / "exports"
REFS_ROOT = ROOT / "web" / "public" / "references"
OUT = EXPORTS / "crosscheck"
DUMMY_HEIGHT_M, DUMMY_MASS_KG = 1.80, 80.0
EXCLUDE = {"890.heavy.f3924-4476.pose.json"}  # 分割の除外ルールを足したので使わない(progress.md)


def clean(v):
    """NaN・numpy の値を JSON に書ける形にする(NaN は null)。"""
    if isinstance(v, dict):
        return {k: clean(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [clean(x) for x in v]
    if isinstance(v, np.ndarray):
        return clean(v.tolist())
    if isinstance(v, (np.floating, float)):
        return None if not math.isfinite(float(v)) else float(v)
    if isinstance(v, (np.integer,)):
        return int(v)
    return v


def compare_section(reps: list, motion: str, cfg: dict) -> dict:
    """自分の球(analyze_rep の結果)とお手本の比較。投球は "compare"、打撃は "compare_batting" に入れる。"""
    cc = cfg["compare"]
    spec = get_motion(motion)
    refs = REFS_ROOT / spec.name
    index = json.loads((refs / "index.json").read_text(encoding="utf-8"))
    correlations = json.loads((refs / "correlations.json").read_text(encoding="utf-8"))
    ranked = rank_by_body(index, DUMMY_HEIGHT_M, DUMMY_MASS_KG)
    ref = reference_stats(ranked, cc["n_mean"], cc["n_width"], list(spec.features))
    comps = compare_features([r.features for r in reps], ref, correlations, cfg, spec)
    players = [load_player(refs / f"{p.id}.json", spec) for p in ranked[: cc["n_width"]]]
    mm = mean_motion(players, cc["n_mean"], cfg, spec)
    aligns = [align_rep(r.t, r.xy, r.index, mm, cfg) for r in reps]
    return {
        "height_m": DUMMY_HEIGHT_M,
        "mass_kg": DUMMY_MASS_KG,
        "ranked": [{"id": p.id, "distance": p.distance} for p in ranked],
        "ref": {k: {"mean": v.mean, "sd": v.sd} for k, v in ref.items()},
        "comparisons": [
            {"key": c.key, "own_mean": c.own_mean, "own_sd": c.own_sd, "z": c.z, "r": c.r, "no_diff": c.no_diff,
             "rankable": c.rankable, "priority": c.priority, "repeat_issue": c.repeat_issue}
            for c in comps
        ],
        "top": [c.key for c in top_items(comps, cc["top_n"])],
        "feature_keys": list(spec.features),
        "feature_modes": {k: v[2] for k, v in spec.features.items()},
        "feature_no_reference_diff": sorted(k for k in spec.features if k in NO_REFERENCE_DIFF),
        "mean_motion": {
            "ids": mm.ids,
            "knots": mm.knots,
            "t0": float(mm.t[0]),
            "n": len(mm.t),
            "count": mm.count,
            "hip_l_x": mm.xy[:, 23, 0],
            "knee_l_y": mm.xy[:, 25, 1],
            "curves": mm.curves,
            "band_mean": mm.band_mean,
            "band_sd": mm.band_sd,
        },
        "align_t": [a.t_keyframe for a in aligns],
        "phase": [phase_differences(a.t_keyframe, r.xy, mm, cfg, spec) for a, r in zip(aligns, reps)],
    }


def main() -> None:
    cfg = CONFIG
    out: dict = {"stage1": {}, "stage2": {}, "stage2_thinned": {}, "compare": {}, "compare_batting": {}}

    for name in ["889.lite.s12.pose.json", "890.lite.s12.pose.json"]:
        pose = load_pose(EXPORTS / name)
        segs, med, act = segment_pose(pose, cfg, cfg["segment"]["points"])
        fc = int(pose.meta["source"]["frame_count"])
        out["stage1"][name] = {
            "median": med,
            "activity": act,
            "segments": [
                {"start_frame": s.start_frame, "end_frame": s.end_frame, "peak_frame": s.peak_frame,
                 "peak_ratio": s.peak_ratio, "accepted": s.accepted, "reason": s.reason,
                 "stage2": list(stage2_range(s, pose.fps_real, fc, cfg)) if s.accepted else None}
                for s in segs
            ],
        }

    reps: dict[str, list] = {"pitching": [], "batting": []}
    # 左右反転した動画(890_mirror など)は入れない
    stage2 = sorted(p for v in ("889", "890") for p in EXPORTS.glob(f"{v}.heavy.f*.pose.json") if p.name not in EXCLUDE)
    thinned = sorted(p for v in ("889", "890") for p in EXPORTS.glob(f"{v}.heavy.s2.f*.pose.json"))
    for path in stage2 + thinned:
        motion = "pitching" if path.name.startswith("889") else "batting"
        pose = load_stage2(path)
        smooth = clean_points(pose.xy, pose.vis, pose.t_real, cfg, smooth=True)
        kf = detect_keyframes(pose, motion, cfg, stage2_search(pose, cfg))
        item = {
            "motion": motion,
            "search": list(stage2_search(pose, cfg)),
            "keyframes": {**kf.as_dict(), "anchor": kf.anchor, "scale": kf.scale, "direction": kf.direction},
            "smooth_r_wrist_x": smooth[:, R_WRIST, 0],
            "smooth_l_knee_y": smooth[:, L_KNEE, 1],
        }
        r = analyze_rep(pose, cfg, motion)
        item["rep"] = {"scale": r.scale, "direction": r.direction, "index": r.index, "features": r.features}
        if path in thinned:
            out["stage2_thinned"][path.name] = item
        else:
            reps[motion].append(r)
            out["stage2"][path.name] = item

    out["compare"] = compare_section(reps["pitching"], "pitching", cfg)
    out["compare_batting"] = compare_section(reps["batting"], "batting", cfg)
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / "expected.json"
    path.write_text(json.dumps(clean(out), ensure_ascii=False), encoding="utf-8")
    print(f"書き出しました: {path}({path.stat().st_size / 1e6:.1f} MB)")
    print(f"  1段目 {len(out['stage1'])} 本、2段目 {len(out['stage2'])} 範囲(+ 2コマごと {len(out['stage2_thinned'])})、比較 投球 {len(reps['pitching'])} 球・打撃 {len(reps['batting'])} スイング")


if __name__ == "__main__":
    main()
