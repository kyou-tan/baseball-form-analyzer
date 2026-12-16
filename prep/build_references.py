"""お手本データ(OBP 投球)を前処理して、アプリに同梱する JSON を作る(ステップ4)。

使い方(prep フォルダで。先に OBP のデータを prep/data/raw/obp/ に置く。置き方は docs/progress.md):
  .venv\\Scripts\\python build_references.py            JSON を web/public/references/pitching/ に書き出す
  .venv\\Scripts\\python build_references.py --check    書き出さずに、前処理が正しいかの確認だけ表示する
  .venv\\Scripts\\python build_references.py --plots    確認用の図を prep/out/obp/ に描く(--check と併用可)

出力(OBP 由来なので CC BY-NC-SA 4.0。LICENSE と README.md も同じフォルダに置く):
  index.json         選手の一覧(身長・体重・投げ腕・競技レベル・平均球速・特徴量の選手平均)
  p_<選手>.json      代表球(球速が選手の中央値に近い1球)の 120Hz の真横 2D 座標とイベント
  correlations.json  特徴量(選手平均)と球速(選手平均)の相関
"""

from __future__ import annotations

import argparse
import copy
import json
import math
import warnings
from pathlib import Path

import numpy as np

from config import CONFIG
from formlab import obp
from formlab.features import PITCHING_FEATURES, fisher_ci95, pearson

PREP = Path(__file__).resolve().parent
RAW = PREP / "data" / "raw" / "obp"
OUT = PREP.parent / "web" / "public" / "references" / "pitching"
PLOTS = PREP / "out" / "obp"


def player_id(user: str) -> str:
    return f"p_{int(user):04d}"


def _num(x: float, digits: int) -> float | None:
    """JSON に入れる数値(NaN は null)。"""
    return None if x is None or not math.isfinite(x) else round(float(x), digits)


def nanmean(values: list[float]) -> float:
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)  # 全部 NaN なら NaN のままでよい
        return float(np.nanmean(values)) if values else float("nan")


def build(cfg: dict) -> tuple[list[dict], dict[str, dict], dict[str, dict], dict[str, list[obp.PreparedPitch]]]:
    """(index, 選手 JSON, correlations, 選手ごとの前処理済みの球) を作る。"""
    oc = cfg["obp"]
    pitches = obp.load_pitches(RAW)
    prepared = [obp.prepare_pitch(p, cfg) for p in pitches]
    by_user: dict[str, list[obp.PreparedPitch]] = {}
    for pp in prepared:
        by_user.setdefault(pp.pitch.user, []).append(pp)

    index, players = [], {}
    for user, pps in by_user.items():
        rep = obp.representative([pp.pitch for pp in pps], oc["foot_plant_event"])
        rp = next(pp for pp in pps if pp.pitch is rep)
        pid = player_id(user)
        feats = {k: nanmean([pp.features[k] for pp in pps]) for k in PITCHING_FEATURES}
        index.append({
            "id": pid,
            "obp_user": user,
            "height_m": round(rep.height_m, 4),
            "mass_kg": round(rep.mass_kg, 2),
            "age_yrs": rep.age_yrs,
            "throws": rep.throws,
            "mirrored": rep.mirrored,
            "level": rep.level,
            "speed_mph": round(float(np.mean([pp.pitch.speed_mph for pp in pps])), 2),
            "n_pitches": len(pps),
            "rep_pitch": rep.session_pitch,
            "features": {k: _num(v, 4) for k, v in feats.items()},
        })
        players[pid] = player_json(pid, rp, cfg)

    speeds = np.array([e["speed_mph"] for e in index])
    correlations = {}
    for k in PITCHING_FEATURES:
        x = np.array([np.nan if e["features"][k] is None else e["features"][k] for e in index])
        r, n = pearson(x, speeds)
        lo, hi = fisher_ci95(r, n)
        correlations[k] = {"r": _num(r, 3), "n": n, "ci95": [_num(lo, 3), _num(hi, 3)]}
    return index, players, correlations, by_user


def player_json(pid: str, pp: obp.PreparedPitch, cfg: dict) -> dict:
    """選手 JSON(設計書「データ形式」)。座標は真横 2D の m(横 = 投球方向が正、縦 = 下が正)で、
    自分の動画と同じ平滑化(Butterworth 12Hz の前後両方向)の後・正規化の前。アプリ側で平滑化し直さない。"""
    oc = cfg["obp"]
    p = pp.pitch
    digits = oc["coord_digits"]
    frames = []
    for i, t in enumerate(pp.t):
        pts = {}
        for j, name in obp.POINT_NAMES.items():
            x, y = pp.xy_m[i, j]
            if math.isfinite(x) and math.isfinite(y):
                pts[name] = [round(float(x), digits), round(float(y), digits)]
        frames.append({"t_ms": round(float(t) * 1000, 1), "pts": pts})
    events_ms = {k: (None if v is None else round(v * 1000, 1)) for k, v in p.events.items()}
    return {
        "id": pid,
        "obp_user": p.user,
        "session_pitch": p.session_pitch,
        "fps": oc["out_hz"],
        "throws": p.throws,
        "mirrored": p.mirrored,
        "speed_mph": p.speed_mph,
        "height_m": round(p.height_m, 4),
        "mass_kg": round(p.mass_kg, 2),
        "trunk_length_m": round(pp.scale_m, 4),
        "foot_plant_event": oc["foot_plant_event"],
        "events_ms": events_ms,
        "features": {k: _num(v, 4) for k, v in pp.features.items()},
        "frames": frames,
    }


def write_json(path: Path, data) -> int:
    text = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    path.write_text(text + "\n", encoding="utf-8")
    return len(text.encode("utf-8"))


def check(cfg: dict, index: list[dict], correlations: dict, by_user: dict) -> None:
    """前処理が正しいかの確認(数値を表示するだけ)。"""
    from formlab.keyframes import detect_keyframes

    pps = [pp for v in by_user.values() for pp in v]
    print(f"球 {len(pps)}・選手 {len(index)}(右投げ {sum(e['throws'] == 'R' for e in index)}・"
          f"左投げ {sum(e['throws'] == 'L' for e in index)} は左右反転)")
    no_fp = [pp.pitch.session_pitch for pp in pps if pp.pitch.events[cfg["obp"]["foot_plant_event"]] is None]
    print(f"足着地のイベントがない球 {len(no_fp)}: {', '.join(no_fp)}(特徴量の選手平均から除く。"
          "リリースより後に記録された足着地もイベントなしとして数える)")
    print(f"代表球に足着地がない選手: {[e['id'] for e in index if e['features']['stride_length@foot_plant'] is None]}")

    # 1. 投球方向が右・投げ腕が右になっているか(リリースで手首が腰より前、投げ腕側の肩が前)
    ahead, arm = [], []
    for pp in pps:
        br = pp.index["ball_release"]
        ahead.append(pp.xy[br, obp.R_WRIST, 0] > 0)
        arm.append(pp.xy[br, obp.R_SHOULDER, 0] > pp.xy[br, obp.L_SHOULDER, 0])
    print(f"リリースで投げ腕の手首が腰より前: {np.mean(ahead) * 100:.0f}%、投げ腕の肩がグラブ側の肩より前: {np.mean(arm) * 100:.0f}%")

    # 2. アプリの検出ルール(OBP は prepare_pitch で平滑化済みなので、ここではかけ直さない)と OBP のイベントの差
    cfg_raw = copy.deepcopy(cfg)
    diffs: dict[str, list[float]] = {"peak_knee": [], "foot_plant": [], "release": []}
    names = {"peak_knee": "peak_knee_height", "foot_plant": cfg["obp"]["foot_plant_event"], "release": "ball_release"}
    for pp in pps:
        px = pp.xy_m / pp.scale_m * cfg["obp"]["px_per_scale"]
        kf = detect_keyframes(obp.as_pose_data(pp.t, px), "pitching", cfg_raw, smooth=False)
        for k, ev in names.items():
            i, sec = getattr(kf, k), pp.pitch.events[ev]
            if i is not None and sec is not None:
                diffs[k].append((pp.t[i] - sec) * 1000)
    tol = cfg["evaluate"]["keyframe_tol_ms"]
    print("アプリの検出ルールと OBP のイベントの差(ms、検出 − OBP):")
    for k, d in diffs.items():
        a = np.array(d)
        print(f"  {k:10s} n={len(a)} 中央値 {np.median(a):+.1f}  10〜90% {np.percentile(a, 10):+.1f}〜{np.percentile(a, 90):+.1f}"
              f"  ±{tol:.1f}ms 以内 {np.mean(np.abs(a) <= tol) * 100:.0f}%")

    # 3. 真横 2D の指標と OBP の 3D 指標(poi_metrics.csv)の相関(1球ごと)
    def poi(pp, key):
        try:
            return float(pp.pitch.poi[key])
        except (KeyError, ValueError):
            return np.nan

    print("真横 2D の指標と OBP の 3D 指標の相関(1球ごと):")
    for a, b, note in [
        ("trunk_tilt@ball_release", "torso_anterior_tilt_br", "リリースでは胸が本塁を向くので、真横の傾き ≒ 前傾"),
        ("trunk_tilt@foot_plant", "torso_anterior_tilt_fp", "足着地では胸が三塁側を向くので、真横の傾き ≒ 側屈(合わなくてよい)"),
        ("front_knee_extension", "lead_knee_extension_from_fp_to_br", ""),
        ("stride_length@foot_plant", "stride_length", "OBP は身長比の 3D の長さ(未確認)"),
        ("elbow_angle@foot_plant", "elbow_flexion_fp", "肘の曲げ = 180° − 肘角度 なので負の相関になる"),
    ]:
        x = np.array([pp.features[a] for pp in pps])
        y = np.array([poi(pp, b) for pp in pps])
        r, n = pearson(x, y)
        print(f"  {a} × {b}: r={r:+.3f}(n={n}){'  ' + note if note else ''}")
    # 踏み出し幅: 3D の足首の距離(身長比)なら OBP の stride_length と一致するか
    x3, x2, y = [], [], []
    for pp in pps:
        fp = pp.index[cfg["obp"]["foot_plant_event"]]
        if fp is None:
            continue
        _, xyz = obp.decimate(pp.pitch.t, pp.pitch.xyz, cfg["obp"]["src_hz"], cfg["obp"]["out_hz"])
        d = xyz[fp, obp.L_ANKLE] - xyz[fp, obp.R_ANKLE]
        x3.append(np.linalg.norm(d) / pp.pitch.height_m)
        x2.append(abs(d[0]) / pp.pitch.height_m)
        y.append(poi(pp, "stride_length"))
    print(f"  踏み出し幅(身長比): 3D の足首の距離 × OBP stride_length r={pearson(x3, y)[0]:+.3f}"
          f"(中央値 {np.median(x3):.3f} / {np.nanmedian(y):.3f})、真横 2D の x の差 r={pearson(x2, y)[0]:+.3f}"
          f"(中央値 {np.median(x2):.3f})")

    # 4. 相関の一覧
    print("特徴量(選手平均)と球速(選手平均)の相関:")
    weak = 0.2  # 設計書「関係が弱い」の初期値(表示の目安だけ。判定はステップ5でアプリの設定に置く)
    for k, c in sorted(correlations.items(), key=lambda kv: -abs(kv[1]["r"] or 0)):
        label, unit, mode = PITCHING_FEATURES[k]
        mark = "" if c["r"] is not None and abs(c["r"]) >= weak else "(弱い)"
        print(f"  {k:32s} r={c['r']:+.3f} 95%CI [{c['ci95'][0]:+.2f}, {c['ci95'][1]:+.2f}] n={c['n']}"
              f"  {label}{'・参考' if mode == 'reference' else ''}{mark}")


def plots(cfg: dict, index: list[dict], by_user: dict, correlations: dict) -> None:
    """確認用の図: 右投げ・左投げの代表球の棒人間(足上げ最高点・足着地・リリース)と、相関の棒グラフ。"""
    import matplotlib.pyplot as plt

    from formlab.plots import BONES  # noqa: F401(日本語フォントの設定を読み込む)

    PLOTS.mkdir(parents=True, exist_ok=True)
    bones = [(11, 12), (11, 13), (13, 15), (12, 14), (14, 16), (11, 23), (12, 24), (23, 24),
             (23, 25), (25, 27), (24, 26), (26, 28)]
    picks = []
    for hand in ("R", "L"):
        e = next(e for e in index if e["throws"] == hand)
        pp = next(pp for pp in by_user[e["obp_user"]] if pp.pitch.session_pitch == e["rep_pitch"])
        picks.append((e, pp))
    fig, axes = plt.subplots(len(picks), 3, figsize=(12, 4.2 * len(picks)))
    for row, (e, pp) in zip(axes, picks):
        for ax, ev in zip(row, ("peak_knee_height", cfg["obp"]["foot_plant_event"], "ball_release")):
            i = pp.index[ev]
            xy = pp.xy[i]
            for a, b in bones:
                color = "tab:red" if a in (12, 14, 24, 26) or b in (14, 16, 26, 28) else "tab:blue"
                ax.plot(xy[[a, b], 0], xy[[a, b], 1], color=color, lw=2)
            ax.set_aspect("equal")
            ax.set_xlim(-2.5, 3.0)
            ax.set_ylim(2.6, -2.2)
            ax.axhline(0, color="0.85", lw=0.5)
            ax.axvline(0, color="0.85", lw=0.5)
            ax.set_title(f"{e['id']}({'左投げ・反転' if e['mirrored'] else '右投げ'}) {ev} {pp.t[i] * 1000:.0f}ms", fontsize=9)
    fig.suptitle("OBP 代表球の真横 2D(正規化後。赤 = 投げ腕側 = 右、投球方向 = 右)")
    fig.tight_layout()
    fig.savefig(PLOTS / "sticks.png", dpi=110)
    plt.close(fig)

    items = sorted(correlations.items(), key=lambda kv: kv[1]["r"] or 0)
    fig, ax = plt.subplots(figsize=(9, 5))
    ys = np.arange(len(items))
    rs = [c["r"] for _, c in items]
    err = np.array([[c["r"] - c["ci95"][0], c["ci95"][1] - c["r"]] for _, c in items]).T
    ax.barh(ys, rs, xerr=err, color=["tab:gray" if abs(r) < 0.2 else "tab:blue" for r in rs], capsize=3)
    ax.set_yticks(ys, [PITCHING_FEATURES[k][0] for k, _ in items], fontsize=8)
    ax.axvline(0, color="k", lw=0.8)
    for v in (-0.2, 0.2):
        ax.axvline(v, color="tab:red", lw=0.8, ls="--")
    ax.set_xlabel("球速との相関 r(選手平均、エラーバーは 95% 信頼区間、灰色は |r| < 0.2)")
    fig.tight_layout()
    fig.savefig(PLOTS / "correlations.png", dpi=110)
    plt.close(fig)
    print(f"図: {PLOTS / 'sticks.png'}、{PLOTS / 'correlations.png'}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--check", action="store_true", help="書き出さずに確認だけ表示する")
    ap.add_argument("--plots", action="store_true", help="確認用の図を prep/out/obp/ に描く")
    args = ap.parse_args()
    cfg = CONFIG
    index, players, correlations, by_user = build(cfg)
    if args.check:
        check(cfg, index, correlations, by_user)
    if args.plots:
        plots(cfg, index, by_user, correlations)
    if args.check:
        return
    OUT.mkdir(parents=True, exist_ok=True)
    for old in OUT.glob("p_*.json"):
        old.unlink()  # 前回の選手 JSON を消してから書く(選手が減ったときに残らないように)
    total = write_json(OUT / "index.json", index)
    total += write_json(OUT / "correlations.json", correlations)
    for pid, data in players.items():
        total += write_json(OUT / f"{pid}.json", data)
    print(f"{OUT} に index.json・correlations.json・選手 {len(players)} 人分を書き出した(合計 {total / 1e6:.1f}MB)")


if __name__ == "__main__":
    main()
