"""2段解析で、1球ずつの分割とキーフレームの検出を行う(ステップ3)。

使い方(prep フォルダで):
  1段目(分割): 動画全体を lite・12コマごとに推定した JSON から、1球ずつの区間と2段目の範囲を出す
    .venv\\Scripts\\python detect_events.py stage1 ..\\exports\\889.lite.s12.pose.json
    → 最後に出る「2段目の範囲」を、検証画面の「2段目: 複数の範囲を…」に貼って推定・保存する

  2段目(キーフレーム): 範囲ごとに全コマ推定した JSON からキーフレームを検出する
    .venv\\Scripts\\python detect_events.py stage2 --motion pitching ..\\exports\\889.heavy.f*.pose.json

  正解との比較: 上に --truth data\\truth\\889.csv を付ける(stage1 は分割、stage2 はキーフレームを採点する)
  左投げ・左打ちの動画は --hand L(解析の前に右の形にそろえる。ステップ9b)

出力は画面への表示だけ(個人の動作データなのでファイルには残さない)。
"""

from __future__ import annotations

import argparse
import glob
from pathlib import Path

from config import CONFIG
from formlab.pose_io import load_pose, load_stage2
from formlab.segment import segment_pose, stage2_range


def cmd_stage1(args: argparse.Namespace) -> None:
    cfg = CONFIG
    pose = load_pose(args.json, args.hand)
    frame_count = int(pose.meta["source"]["frame_count"])
    segs, med, _ = segment_pose(pose, cfg, cfg["segment"]["points"])
    print(f"{args.json.name}: {pose.n} コマ({pose.frame_step}コマごと)、動きの中央値 {med:.0f} px/秒")
    ranges = []
    for s in segs:
        mark = "採用" if s.accepted else "除外"
        line = f"  [{mark}] #{s.start_frame}〜#{s.end_frame}(実時間 {s.start_t:.2f}〜{s.end_t:.2f} 秒)山 #{s.peak_frame}(中央値の{s.peak_ratio:.1f}倍)"
        if s.accepted:
            r = stage2_range(s, pose.fps_real, frame_count, cfg)
            ranges.append(r)
            line += f" → 2段目 #{r[0]}〜#{r[1]}"
        else:
            line += f" {s.reason}"
        print(line)
    print(f"採用 {len(ranges)} 球")
    print("2段目の範囲(検証画面に貼る):")
    print(", ".join(f"{a}-{b}" for a, b in ranges))
    if args.truth:
        from formlab.evaluate import load_truth, score_segments

        truth = load_truth(args.truth)
        print()
        print(score_segments([s for s in segs if s.accepted], truth, ranges).report())


def cmd_stage2(args: argparse.Namespace) -> None:
    from formlab.keyframes import detect_keyframes
    from formlab.rep import stage2_search

    cfg = CONFIG
    paths = sorted({Path(p) for pat in args.json for p in (glob.glob(str(pat)) or [str(pat)])},
                   key=lambda p: load_range_first(p))
    truth = None
    if args.truth:
        from formlab.evaluate import load_truth

        truth = load_truth(args.truth)
    found: dict[int, dict[str, int | None]] = {}
    fps = None
    for path in paths:
        pose = load_stage2(path, args.hand)
        fps = pose.fps_real
        # 基準(手首の速さ最大)は、2段目で前後に足した余白を除いた範囲で探す(1段目の間引きの分だけ広げる)
        kf = detect_keyframes(pose, args.motion, cfg, stage2_search(pose, cfg))
        rep = None
        if truth:
            ov = [(min(pose.frame[-1], tr.end) - max(pose.frame[0], tr.start), tr.rep) for tr in truth]
            best = max(ov) if ov else None
            rep = best[1] if best and best[0] > 0 else None
        vals = "  ".join(f"{k}=#{v}" for k, v in kf.as_dict().items() if v is not None)
        note = f"  ※{'、'.join(kf.notes)}" if kf.notes else ""
        tag = f"{rep}球目" if rep is not None else "正解なし"
        print(f"{path.name}({tag}): {vals}  基準 #{kf.anchor}  スケール {kf.scale:.0f}px  向き {kf.direction:+d}{note}")
        if rep is not None:
            found[rep] = kf.as_dict()
    if truth and fps:
        from formlab.evaluate import score_keyframes

        ev = cfg["evaluate"]
        print()
        print(score_keyframes(found, truth, fps, ev["keyframe_tol_ms"], ev["keyframe_strict_ms"]).report())
        if args.motion == "pitching":
            print()
            print("参考: リリースの正解を「右手首が鼻より前に出た最初のコマ」と比べた場合")
            print(score_keyframes(found, truth, fps, ev["keyframe_tol_ms"], ev["keyframe_strict_ms"],
                                  names=("release",), alias={"release": "wrist_passes_head"}).report())


def load_range_first(path: Path) -> int:
    """ファイル名の .f<先頭>-<末尾> から先頭のコマ番号(並べ替え用)。無ければ 0。"""
    import re

    m = re.search(r"\.f(\d+)-\d+\.pose\.json$", path.name)
    return int(m.group(1)) if m else 0


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p1 = sub.add_parser("stage1", help="1段目: 1球ずつの分割")
    p1.add_argument("json", type=Path)
    p1.add_argument("--truth", type=Path)
    p1.add_argument("--hand", choices=["R", "L"], default="R", help="投げる手・打席(L は左投げ・左打ち)")
    p1.set_defaults(func=cmd_stage1)
    p2 = sub.add_parser("stage2", help="2段目: キーフレームの検出")
    p2.add_argument("json", type=Path, nargs="+", help="範囲ごとの JSON(ワイルドカード可)")
    p2.add_argument("--motion", choices=["pitching", "batting"], required=True)
    p2.add_argument("--truth", type=Path)
    p2.add_argument("--hand", choices=["R", "L"], default="R", help="投げる手・打席(L は左投げ・左打ち)")
    p2.set_defaults(func=cmd_stage2)
    args = ap.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
