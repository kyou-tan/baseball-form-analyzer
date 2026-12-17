"""お手本データ(OBP 投球・打撃)を前処理して、アプリに同梱する JSON を作る(ステップ4、打撃はステップ8)。

使い方(prep フォルダで。先に OBP のデータを prep/data/raw/obp/(打撃は obp/hitting/)に置く。置き方は docs/progress.md):
  .venv\\Scripts\\python build_references.py            JSON を web/public/references/pitching/ に書き出す
  .venv\\Scripts\\python build_references.py --check    書き出さずに、前処理が正しいかの確認だけ表示する
  .venv\\Scripts\\python build_references.py --plots    確認用の図を prep/out/obp/ に描く(--check と併用可)
  --motion batting を付けると打撃(web/public/references/batting/、図は prep/out/obp_batting/)

出力(OBP 由来なので CC BY-NC-SA 4.0。LICENSE と README.md は references/ の直下):
  index.json         選手の一覧(身長・体重・投げ腕/打席・競技レベル・平均球速/バットスピード・特徴量の選手平均)
  p_<選手>.json      代表球(球速が選手の中央値に近い1球)の 120Hz の真横 2D 座標とイベント
                     (打撃は b_<選手>.json。バットスピードが選手の中央値に近い1スイング)
  correlations.json  特徴量(選手平均)と球速(打撃はバットスピード。選手平均)の相関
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
from formlab.motions import get_motion

PREP = Path(__file__).resolve().parent
RAW = PREP / "data" / "raw" / "obp"
OUT = PREP.parent / "web" / "public" / "references" / "pitching"
PLOTS = PREP / "out" / "obp"
# 動作ごとの置き場所: 元データ・出力・図・選手 ID の頭文字
PATHS = {
    "pitching": (RAW, OUT, PLOTS, "p"),
    "batting": (RAW / "hitting", OUT.parent / "batting", PREP / "out" / "obp_batting", "b"),
}


def player_id(user: str, prefix: str = "p") -> str:
    return f"{prefix}_{int(user):04d}"


def foot_plant_event(cfg: dict, motion: str) -> str:
    return cfg["obp"]["foot_plant_event" if motion == "pitching" else "foot_plant_event_batting"]


def _num(x: float, digits: int) -> float | None:
    """JSON に入れる数値(NaN は null)。"""
    return None if x is None or not math.isfinite(x) else round(float(x), digits)


def nanmean(values: list[float]) -> float:
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)  # 全部 NaN なら NaN のままでよい
        return float(np.nanmean(values)) if values else float("nan")


def build(cfg: dict, motion: str = "pitching") -> tuple[list[dict], dict[str, dict], dict[str, dict], dict[str, list[obp.PreparedPitch]]]:
    """(index, 選手 JSON, correlations, 選手ごとの前処理済みの球) を作る。"""
    spec = get_motion(motion)
    raw, _, _, prefix = PATHS[motion]
    fp_event = foot_plant_event(cfg, motion)
    trials = obp.load_pitches(raw) if motion == "pitching" else obp.load_swings(raw)
    prepared = [obp.prepare_pitch(p, cfg, motion=motion) for p in trials]
    by_user: dict[str, list[obp.PreparedPitch]] = {}
    for pp in prepared:
        by_user.setdefault(pp.pitch.user, []).append(pp)

    index, players = [], {}
    for user, pps in by_user.items():
        if motion == "pitching":
            rep = obp.representative([pp.pitch for pp in pps], fp_event)
        else:
            rep = obp.representative_swing([pp.pitch for pp in pps], fp_event)
        rp = next(pp for pp in pps if pp.pitch is rep)
        pid = player_id(user, prefix)
        feats = {k: nanmean([pp.features[k] for pp in pps]) for k in spec.features}
        entry = {
            "id": pid,
            "obp_user": user,
            "height_m": round(rep.height_m, 4),
            "mass_kg": round(rep.mass_kg, 2),
            "age_yrs": rep.age_yrs,
        }
        if motion == "pitching":
            entry.update(throws=rep.throws, mirrored=rep.mirrored, level=rep.level,
                         speed_mph=round(float(np.mean([pp.pitch.speed_mph for pp in pps])), 2),
                         n_pitches=len(pps), rep_pitch=rep.session_pitch)
        else:
            # speed_mph はバットスピード(最大)の選手平均(投球の球速と同じ列名にして、アプリで同じように扱う)
            entry.update(bats=rep.bats, mirrored=rep.mirrored, level=rep.level,
                         speed_mph=round(float(np.mean([pp.pitch.speed_mph for pp in pps])), 2),
                         n_swings=len(pps), rep_swing=rep.session_swing)
        entry["features"] = {k: _num(v, 4) for k, v in feats.items()}
        index.append(entry)
        players[pid] = player_json(pid, rp, cfg, motion)

    speeds = np.array([e["speed_mph"] for e in index])
    correlations = {}
    for k in spec.features:
        x = np.array([np.nan if e["features"][k] is None else e["features"][k] for e in index])
        r, n = pearson(x, speeds)
        lo, hi = fisher_ci95(r, n)
        correlations[k] = {"r": _num(r, 3), "n": n, "ci95": [_num(lo, 3), _num(hi, 3)]}
    return index, players, correlations, by_user


def player_json(pid: str, pp: obp.PreparedPitch, cfg: dict, motion: str = "pitching") -> dict:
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
    events_ms = {k: (None if v is None else round(v * 1000, 1)) for k, v in pp.events.items()}
    head = {"id": pid, "obp_user": p.user}
    if motion == "pitching":
        head.update(session_pitch=p.session_pitch, fps=oc["out_hz"], throws=p.throws)
    else:
        head.update(session_swing=p.session_swing, fps=oc["out_hz"], bats=p.bats)
    return {
        **head,
        "mirrored": p.mirrored,
        "speed_mph": p.speed_mph,
        "height_m": round(p.height_m, 4),
        "mass_kg": round(p.mass_kg, 2),
        "trunk_length_m": round(pp.scale_m, 4),
        "foot_plant_event": foot_plant_event(cfg, motion),
        # 打撃の events_ms.impact の出どころ("rule" = アプリと同じ検出ルール、"contact" = OBP のコンタクト)
        **({"impact_event": pp.impact_source} if motion == "batting" else {}),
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
        # 3D(ステップ9): POI は骨盤・胸郭の向き(セグメント)、こちらは関節中心の線。値はずれてよく、傾向が合うかを見る
        ("pelvis_rotation@foot_plant", "pelvis_rotation_fp", "3D"),
        ("shoulder_rotation@foot_plant", "torso_rotation_fp", "3D。肩の線は肩甲骨の動きが入る"),
        ("hip_shoulder_separation@foot_plant", "rotation_hip_shoulder_separation_fp", "3D"),
    ]:
        x = np.array([pp.features[a] for pp in pps])
        y = np.array([poi(pp, b) for pp in pps])
        r, n = pearson(x, y)
        ok = np.isfinite(x) & np.isfinite(y)
        diff = f"  差の中央値 {np.median(x[ok] - y[ok]):+.1f}" if ok.any() else ""
        print(f"  {a} × {b}: r={r:+.3f}(n={n}){diff}{'  ' + note if note else ''}")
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


def check_batting(cfg: dict, index: list[dict], correlations: dict, by_user: dict) -> None:
    """打撃の前処理が正しいかの確認と、アプリの検出ルールと OBP のイベントの差(数値を表示するだけ)。"""
    from formlab.features import BATTING_FEATURES
    from formlab.keyframes import detect_keyframes, shoulder_turn

    fp_ev = foot_plant_event(cfg, "batting")
    pps = [pp for v in by_user.values() for pp in v]
    print(f"スイング {len(pps)}・選手 {len(index)}(右打ち {sum(e['bats'] == 'R' for e in index)}・"
          f"左打ち {sum(e['bats'] == 'L' for e in index)} は左右反転)")
    for ev in ("foot_contact", "foot_plant", "contact"):
        miss = [pp.pitch.session_swing for pp in pps if pp.pitch.events[ev] is None]
        print(f"  {ev} のイベントがないスイング {len(miss)}"
              + ("(コンタクトより後に記録された足着地を含む)" if ev != "contact" else ""))
    src = [pp.impact_source for pp in pps]
    print(f"お手本のインパクト({cfg['obp']['impact_event_batting']}): 検出ルール {src.count('rule')}・"
          f"コンタクトで代用 {src.count('contact')}・なし {src.count(None)}")
    # インパクトの時点の違いが特徴量に与える差(検出ルール − コンタクト、ルールで決めたスイングだけ)
    from formlab.angles import front_knee_angle, trunk_tilt
    for name, fn in (("体幹の傾き", trunk_tilt), ("前足の膝角度", front_knee_angle)):
        d = [fn(pp.xy)[pp.index["impact"]] - fn(pp.xy)[pp.index["contact"]] for pp in pps
             if pp.impact_source == "rule" and pp.index.get("contact") is not None]
        if d:
            print(f"  {name}(インパクト)の差 検出ルール − コンタクト: 中央値 {np.median(d):+.2f}°"
                  f"(10〜90% {np.percentile(d, 10):+.2f}〜{np.percentile(d, 90):+.2f}、n={len(d)})")
    print(f"代表スイングに足着地がない選手: {[e['id'] for e in index if e['features']['stride_length@foot_plant'] is None]}")
    hs = np.array([e["height_m"] for e in index]) * 100
    ws = np.array([e["mass_kg"] for e in index])
    print(f"身長 {hs.min():.0f}〜{hs.max():.0f}cm(中央値 {np.median(hs):.0f})、体重 {ws.min():.0f}〜{ws.max():.0f}kg"
          f"(中央値 {np.median(ws):.0f})、バットスピード {min(e['speed_mph'] for e in index):.1f}〜"
          f"{max(e['speed_mph'] for e in index):.1f}mph")

    # 1. 向き: 足着地で前足(左)の足首が軸足より投手側(+x)、インパクトで手首が腰より投手側
    ahead, lead = [], []
    for pp in pps:
        fp, imp = pp.index[fp_ev], pp.index["impact"]
        if fp is not None:
            ahead.append(pp.xy[fp, obp.L_ANKLE, 0] > pp.xy[fp, obp.R_ANKLE, 0])
        if imp is not None:
            lead.append(np.nanmean(pp.xy[imp, [obp.L_WRIST, obp.R_WRIST], 0]) > 0)
    print(f"足着地で前足の足首が軸足より投手側: {np.mean(ahead) * 100:.0f}%、インパクトで両手首の平均が腰より投手側: "
          f"{np.mean(lead) * 100:.0f}%")
    start = [(pp.pitch.events[fp_ev] - pp.t[0]) for pp in pps if pp.pitch.events[fp_ev] is not None]
    print(f"記録の始まり〜足着地: 中央値 {np.median(start):.2f}秒(最小 {np.min(start):.2f}、10% 点 {np.percentile(start, 10):.2f})")

    # 2. アプリの検出ルールと OBP のイベントの差(検出 − OBP)。OBP は平滑化済みなのでかけ直さない。
    #    足着地は OBP にかかと・つま先がないので足首で代用。インパクトは肩の幅のルールを OBP の足着地から当てる
    tol = cfg["evaluate"]["keyframe_tol_ms"]
    kc = cfg["keyframes"]
    diffs: dict[str, list[float]] = {"足着地 − 接地(fp_10)": [], "足着地 − 足着地(fp_100)": [],
                                     "インパクト(自分の足着地から)− コンタクト": [], "インパクト(OBP の足着地から)− コンタクト": [],
                                     "両手首の速さ最大 − コンタクト": []}
    for pp in pps:
        ev = pp.pitch.events
        px = pp.xy_m / pp.scale_m * cfg["obp"]["px_per_scale"]
        pose = obp.as_pose_data(pp.t, px)
        kf = detect_keyframes(pose, "batting", cfg, smooth=False)
        if kf.foot_plant is not None:
            for name, key in (("足着地 − 接地(fp_10)", "foot_contact"), ("足着地 − 足着地(fp_100)", "foot_plant")):
                if ev[key] is not None:
                    diffs[name].append((pp.t[kf.foot_plant] - ev[key]) * 1000)
        if ev["contact"] is None:
            continue
        if kf.impact is not None:
            diffs["インパクト(自分の足着地から)− コンタクト"].append((pp.t[kf.impact] - ev["contact"]) * 1000)
        fp = pp.index[fp_ev]
        if fp is not None:
            win_end = min(len(pp.t), fp + int(round(kc["release_search_sec"] * cfg["obp"]["out_hz"])) + 1)
            imp = shoulder_turn(pp.xy, fp, win_end, int(round(kc["impact_max_search_sec"] * cfg["obp"]["out_hz"])),
                                kc["impact_shoulder_ratio"])
            if imp is not None:
                diffs["インパクト(OBP の足着地から)− コンタクト"].append((pp.t[imp] - ev["contact"]) * 1000)
        if kf.anchor is not None:
            diffs["両手首の速さ最大 − コンタクト"].append((pp.t[kf.anchor] - ev["contact"]) * 1000)
    print(f"アプリの検出ルールと OBP のイベントの差(ms、検出 − OBP。基準 ±{tol:.1f}ms = 30fps で ±2コマ):")
    for k, d in diffs.items():
        a = np.array(d)
        if len(a) == 0:
            print(f"  {k}: なし")
            continue
        print(f"  {k:36s} n={len(a)} 中央値 {np.median(a):+.1f}  10〜90% {np.percentile(a, 10):+.1f}〜"
              f"{np.percentile(a, 90):+.1f}  ±{tol:.1f}ms 以内 {np.mean(np.abs(a) <= tol) * 100:.0f}%")
    # 肩の幅のルールの割合を変えたとき(OBP の足着地から)
    print("  肩の幅のルールの割合を変えたとき(OBP の足着地から、中央値 / ±66.7ms 以内):")
    for ratio in (0.3, 0.4, 0.5, 0.6, 0.7):
        d = []
        for pp in pps:
            fp, ev = pp.index[fp_ev], pp.pitch.events["contact"]
            if fp is None or ev is None:
                continue
            win_end = min(len(pp.t), fp + int(round(kc["release_search_sec"] * cfg["obp"]["out_hz"])) + 1)
            imp = shoulder_turn(pp.xy, fp, win_end, int(round(kc["impact_max_search_sec"] * cfg["obp"]["out_hz"])), ratio)
            if imp is not None:
                d.append((pp.t[imp] - ev) * 1000)
        a = np.array(d)
        print(f"    {ratio:.1f}: n={len(a)} 中央値 {np.median(a):+.1f}ms  ±{tol:.1f}ms 以内 {np.mean(np.abs(a) <= tol) * 100:.0f}%")

    # 3. 真横 2D の指標と OBP の 3D 指標の相関(1スイングごと)
    def poi(pp, key):
        try:
            return float(pp.pitch.poi[key])
        except (KeyError, ValueError):
            return np.nan

    print("真横 2D の指標と OBP の 3D 指標の相関(1スイングごと):")
    for a, b, note in [
        ("front_knee_angle@impact", "lead_knee_launchpos_x", "OBP は足着地の膝の曲げ(時点が違う。曲げなので負の相関になる)"),
        ("trunk_tilt@impact", "torso_swing_max_x", "OBP は 3D の体幹の角度の最大(定義が違うので目安)"),
    ]:
        x = np.array([pp.features[a] for pp in pps])
        y = np.array([poi(pp, b) for pp in pps])
        r, n = pearson(x, y)
        print(f"  {a} × {b}: r={r:+.3f}(n={n})  {note}")

    print("特徴量(選手平均)とバットスピード(選手平均)の相関:")
    for k, c in sorted(correlations.items(), key=lambda kv: -abs(kv[1]["r"] or 0)):
        label, unit, mode = BATTING_FEATURES[k]
        if c["r"] is None:
            print(f"  {k:32s} r=なし(OBP で測れない)  {label}{'・参考' if mode == 'reference' else ''}")
            continue
        mark = "" if abs(c["r"]) >= 0.2 else "(弱い)"
        print(f"  {k:32s} r={c['r']:+.3f} 95%CI [{c['ci95'][0]:+.2f}, {c['ci95'][1]:+.2f}] n={c['n']}"
              f"  {label}{'・参考' if mode == 'reference' else ''}{mark}")
    for k in BATTING_FEATURES:
        v = np.array([e["features"][k] for e in index if e["features"][k] is not None])
        if len(v):
            print(f"  選手平均の分布 {k}: 中央値 {np.median(v):.2f}、10〜90% {np.percentile(v, 10):.2f}〜{np.percentile(v, 90):.2f}")


def plots_batting(cfg: dict, index: list[dict], by_user: dict, correlations: dict) -> None:
    """確認用の図: 右打ち・左打ち(反転)の代表スイングの棒人間(足着地の 0.3秒前・足着地・インパクト)。"""
    import matplotlib.pyplot as plt

    from formlab.plots import BONES  # noqa: F401(日本語フォントの設定を読み込む)

    out = PATHS["batting"][2]
    out.mkdir(parents=True, exist_ok=True)
    bones = [(11, 12), (11, 13), (13, 15), (12, 14), (14, 16), (11, 23), (12, 24), (23, 24),
             (23, 25), (25, 27), (24, 26), (26, 28)]
    fp_ev = foot_plant_event(cfg, "batting")
    picks = []
    for hand in ("R", "L"):
        e = next(e for e in index if e["bats"] == hand)
        pp = next(pp for pp in by_user[e["obp_user"]] if pp.pitch.session_swing == e["rep_swing"])
        picks.append((e, pp))
    fig, axes = plt.subplots(len(picks), 3, figsize=(12, 4.2 * len(picks)))
    for row, (e, pp) in zip(axes, picks):
        fp = pp.index[fp_ev]
        for ax, (name, i) in zip(row, (("足着地の0.3秒前", max(0, fp - 36)), ("足着地", fp), ("インパクト", pp.index["impact"]))):
            xy = pp.xy[i]
            for a, b in bones:
                color = "tab:red" if a in (12, 14, 24, 26) or b in (14, 16, 26, 28) else "tab:blue"
                ax.plot(xy[[a, b], 0], xy[[a, b], 1], color=color, lw=2)
            ax.set_aspect("equal")
            ax.set_xlim(-2.5, 2.5)
            ax.set_ylim(2.6, -2.2)
            ax.axhline(0, color="0.85", lw=0.5)
            ax.axvline(0, color="0.85", lw=0.5)
            ax.set_title(f"{e['id']}({'左打ち・反転' if e['mirrored'] else '右打ち'}) {name} {pp.t[i] * 1000:.0f}ms", fontsize=9)
    fig.suptitle("OBP 打撃の代表スイングの真横 2D(正規化後。赤 = 右 = 軸足側、投手方向 = 右)")
    fig.tight_layout()
    fig.savefig(out / "sticks.png", dpi=110)
    plt.close(fig)
    print(f"図: {out / 'sticks.png'}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--check", action="store_true", help="書き出さずに確認だけ表示する")
    ap.add_argument("--plots", action="store_true", help="確認用の図を prep/out/obp/ に描く")
    ap.add_argument("--motion", choices=["pitching", "batting"], default="pitching")
    args = ap.parse_args()
    cfg = CONFIG
    _, out, _, prefix = PATHS[args.motion]
    index, players, correlations, by_user = build(cfg, args.motion)
    if args.check:
        (check if args.motion == "pitching" else check_batting)(cfg, index, correlations, by_user)
    if args.plots:
        (plots if args.motion == "pitching" else plots_batting)(cfg, index, by_user, correlations)
    if args.check:
        return
    out.mkdir(parents=True, exist_ok=True)
    for old in out.glob(f"{prefix}_*.json"):
        old.unlink()  # 前回の選手 JSON を消してから書く(選手が減ったときに残らないように)
    total = write_json(out / "index.json", index)
    total += write_json(out / "correlations.json", correlations)
    for pid, data in players.items():
        total += write_json(out / f"{pid}.json", data)
    print(f"{out} に index.json・correlations.json・選手 {len(players)} 人分を書き出した(合計 {total / 1e6:.1f}MB)")


if __name__ == "__main__":
    main()
