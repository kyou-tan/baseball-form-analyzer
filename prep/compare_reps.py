"""自分の投球(複数球)と、体格の近いお手本(OBP)を比べる(ステップ5)。

使い方(prep フォルダで):
  .venv\\Scripts\\python compare_reps.py --height-cm <身長cm> --mass-kg <体重kg> "..\\exports\\889.heavy.f*.pose.json"
  --plots を付けると prep/out/compare/ に図を出す(個人の動作データなので、コミットしない場所)

身長・体重は引数で渡すだけで、どこにも保存しない。
処理: 球ごとにキーフレーム検出 → 平滑化 → 正規化 → 特徴量 → お手本の平均と幅 → 標準化した差・ばらつき・優先順位、
     お手本の平均骨格とキーフレーム + DTW の時間合わせ、区間ごとの角度の差。
"""

from __future__ import annotations

import argparse
import glob
import json
import math
from pathlib import Path

import numpy as np

from config import CONFIG
from formlab.compare import (KEY_EVENTS, align_rep, compare_features, load_player, mean_motion, phase_differences,
                             rank_by_body, reference_stats, top_items)
from formlab.pose_io import load_pose
from formlab.rep import analyze_rep

PREP = Path(__file__).resolve().parent
REFS = PREP.parent / "web" / "public" / "references" / "pitching"
OUT = PREP / "out" / "compare"
SERIES_JA = {"front_knee_angle": "前足の膝角度", "trunk_tilt": "体幹の前傾", "elbow_angle": "肘角度",
             "elbow_height": "肘の高さ"}


def fmt(v: float, unit: str) -> str:
    if not math.isfinite(v):
        return "—"
    return f"{v:.2f}" if unit == "体幹長比" else f"{v:.1f}"


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("json", nargs="+", help="2段目の範囲ごとの JSON(ワイルドカード可)")
    ap.add_argument("--height-cm", type=float, required=True)
    ap.add_argument("--mass-kg", type=float, required=True)
    ap.add_argument("--plots", action="store_true")
    args = ap.parse_args()
    cfg = CONFIG
    cc = cfg["compare"]

    paths = sorted({Path(p) for pat in args.json for p in (glob.glob(pat) or [pat])})
    reps = []
    for p in paths:
        try:
            reps.append(analyze_rep(load_pose(p), cfg))
        except ValueError as e:
            print(f"{p.name}: 比較から外す({e})")
    if not reps:
        raise SystemExit("比べられる球がありません")

    index = json.loads((REFS / "index.json").read_text(encoding="utf-8"))
    correlations = json.loads((REFS / "correlations.json").read_text(encoding="utf-8"))
    ranked = rank_by_body(index, args.height_cm / 100, args.mass_kg)
    ref = reference_stats(ranked, cc["n_mean"], cc["n_width"])
    comps = compare_features([r.features for r in reps], ref, correlations, cfg)
    top = top_items(comps, cc["top_n"])

    # ---- お手本 ----
    hs = np.array([e["height_m"] for e in index]) * 100
    ws = np.array([e["mass_kg"] for e in index])
    print(f"自分の球: {len(reps)} 球  /  OBP: {len(index)} 人(身長 {hs.min():.0f}〜{hs.max():.0f}cm・中央値 {np.median(hs):.0f}、"
          f"体重 {ws.min():.0f}〜{ws.max():.0f}kg・中央値 {np.median(ws):.0f})")
    lower_h = (hs < args.height_cm).sum()
    print(f"  あなたより背の低い選手: {lower_h} 人")
    print(f"\nお手本(体格の近い順。上位 {cc['n_mean']} 名 = 平均、上位 {cc['n_width']} 名 = 幅)")
    for k, p in enumerate(ranked[: cc["n_width"]], 1):
        e = p.entry
        mark = "★" if k <= cc["n_mean"] else "  "
        print(f"  {mark}{k:2d}. {e['id']}  {e['height_m'] * 100:5.1f}cm {e['mass_kg']:5.1f}kg  "
              f"{e['speed_mph']:4.1f}mph({e['speed_mph'] * 1.609:5.1f}km/h)  {e['level']:<12} 距離 {p.distance:.2f}")

    # ---- 再現性 ----
    print(f"\n球ごとの値(キーフレームのコマ: 足上げ最高点 / 足着地 / リリース)")
    for i, r in enumerate(reps, 1):
        kf = r.keyframes
        print(f"  {i}球目  #{kf.peak_knee} / #{kf.foot_plant} / #{kf.release}  スケール {r.scale:.0f}px"
              + (f"  ※{'、'.join(r.notes)}" if r.notes else ""))

    issues = [c for c in comps if c.repeat_issue]
    print(f"\n■ 再現性の課題(球ごとのばらつきが、お手本の幅の {cc['repeat_sd_ratio']} 倍を超える)")
    if not issues:
        print("  なし")
    for c in issues:
        print(f"  {c.label}{'(参考)' if c.mode == 'reference' else ''}: ばらつき {fmt(c.own_sd, c.unit)}{c.unit} / "
              f"お手本の幅 {fmt(c.ref_sd, c.unit)}{c.unit}(比 {c.own_sd / c.ref_sd:.2f})")

    print(f"\n■ まず見るべき点(|球速との相関| × |標準化した差| の大きい順、|r| < {cc['min_abs_r']} と参考の指標は除く、差なしは除く)")
    if not top:
        print("  なし(順位づけに使う指標はすべて「差なし」)")
    for k, c in enumerate(top, 1):
        trend = "大きい" if c.r > 0 else "小さい"
        mine = "大きい" if c.z > 0 else "小さい"
        print(f"  {k}. {c.label}: あなた {fmt(c.own_mean, c.unit)}{c.unit} / お手本 {fmt(c.ref_mean, c.unit)}{c.unit}  "
              f"z={c.z:+.2f}  r={c.r:+.2f}  優先度 {c.priority:.2f}")
        print(f"     球速の速い選手ほどこの値が{trend}傾向(相関であって因果ではない)。あなたはお手本より{mine}")

    print("\n■ 全指標(優先度順)")
    print(f"  {'指標':<34}{'あなた(平均±ばらつき)':>22}{'お手本(平均・幅)':>20}{'z':>7}{'r':>7}  判定")
    for c in comps:
        own = f"{fmt(c.own_mean, c.unit)}±{fmt(c.own_sd, c.unit)}"
        refs = f"{fmt(c.ref_mean, c.unit)}・{fmt(c.ref_sd, c.unit)}"
        verdict = "差なし" if c.no_diff else ("差あり" if math.isfinite(c.z) else "—")
        tags = []
        if c.mode == "reference":
            tags.append("参考")
        elif not c.rankable:
            tags.append("相関が弱い")
        if c.repeat_issue:
            tags.append("再現性")
        tags += c.notes
        print(f"  {c.label + '[' + c.unit + ']':<34}{own:>22}{refs:>20}{c.z:7.2f}{c.r:7.2f}  {verdict}"
              + (f"({'・'.join(tags)})" if tags else ""))

    # ---- 時間合わせ ----
    players = [load_player(REFS / f"{p.id}.json") for p in ranked[: cc["n_width"]]]
    mm = mean_motion(players, cc["n_mean"], cfg)
    print(f"\n■ 時間合わせ(方式: {'キーフレームだけ' if cc['align'] == 'keyframe' else 'キーフレーム + DTW'}。"
          f"共通の時間軸: 足着地 = 0。お手本 {cc['n_mean']} 名の平均のキーフレーム: "
          f"足上げ最高点 {mm.knots[0] * 1000:.0f}ms、リリース {mm.knots[2] * 1000:+.0f}ms)")
    aligns = []
    for i, r in enumerate(reps, 1):
        al = align_rep(r.t, r.xy, r.index, mm, cfg)
        aligns.append(al)
        fp = r.index["foot_plant"]
        own_ms = [(r.t[r.index[k]] - r.t[fp]) * 1000 if r.index.get(k) is not None else math.nan for k in KEY_EVENTS]
        sel = np.isfinite(al.t_dtw) & (al.t_dtw >= mm.knots[0]) & (al.t_dtw <= mm.knots[2])
        shift = np.abs(al.t_dtw - al.t_keyframe)[sel] * 1000
        print(f"  {i}球目: 足上げ最高点 {own_ms[0]:.0f}ms、リリース {own_ms[2]:+.0f}ms(自分の足着地から)。"
              f"(参考)DTW にするとキーフレームだけの対応から動く量: 平均 {shift.mean():.1f}ms・最大 {shift.max():.1f}ms")

    print("\n■ 区間ごとの角度の差(自分 − お手本の平均、時間合わせ後の区間平均。球の平均 ± ばらつき)")
    diffs = [phase_differences(al.t_common, r.xy, mm, cfg) for r, al in zip(reps, aligns)]
    for phase in diffs[0]:
        parts = []
        for k in cc["dtw_series"]:
            v = np.array([d[phase][k] for d in diffs])
            parts.append(f"{SERIES_JA[k]} {np.nanmean(v):+.1f}±{np.nanstd(v, ddof=1):.1f}°")
        print(f"  {phase}: " + "、".join(parts))

    if args.plots:
        from compare_plots import plot_all

        OUT.mkdir(parents=True, exist_ok=True)
        for f in plot_all(OUT, reps, aligns, mm, comps, cfg):
            print(f"図: {f}")


if __name__ == "__main__":
    main()
