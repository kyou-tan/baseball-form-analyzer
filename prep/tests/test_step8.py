"""ステップ8: 打撃(素振り)の前処理・特徴量・インパクト検出・比較の単体テスト(合成データ。OBP の元データは使わない)。"""

import copy
import math

import numpy as np
import pytest

from build_references import player_id
from config import CONFIG
from formlab import obp
from formlab.compare import PlayerMotion, align_rep, compare_features, mean_motion, phase_differences
from formlab.features import BATTING_FEATURES, batting_features, head_move
from formlab.keyframes import shoulder_turn
from formlab.motions import BATTING, PITCHING, get_motion
from formlab.pose_io import (L_ANKLE, L_HIP, L_KNEE, L_SHOULDER, L_WRIST, N_POINTS, NOSE, R_ANKLE, R_HIP, R_KNEE,
                             R_SHOULDER, R_WRIST)

FS = 120.0


# ---------- 点の対応・イベント ----------
def test_hitting_mapping_right_and_left():
    r = obp.hitting_mapping("R")
    assert r["lsjc"] == L_SHOULDER and r["rajc"] == R_ANKLE and r["left_hip"] == L_HIP
    left = obp.hitting_mapping("L")
    # 左打者は前足(投手側)が右足なので、右の点を MediaPipe の左に当てる
    assert left["rsjc"] == L_SHOULDER and left["lsjc"] == R_SHOULDER
    assert left["rkjc"] == L_KNEE and left["lkjc"] == R_KNEE
    assert sorted(left.values()) == sorted(r.values())
    with pytest.raises(ValueError):
        obp.hitting_mapping("S")


def test_parse_hitting_rows_with_events():
    header = ["session_swing", "time"]
    for name in obp.HITTING_LANDMARK_TO_MP:
        header += [f"{name}_{a}" for a in "xyz"]
    header += list(obp.HITTING_EVENT_COLUMNS.values())
    rows = []
    for i in range(3):
        row = ["5_1", f"{i / 360:.4f}"]
        for c in header[2:-3]:
            row.append(str(float(header.index(c))) if c.endswith("_x") else "1.0")
        row += ["0.10", "", "0.30"]
        rows.append(row)
    t, xyz, ev = obp.parse_landmark_rows(header, rows, obp.hitting_mapping("L"), obp.HITTING_EVENT_COLUMNS)
    assert ev == {"foot_contact": 0.10, "foot_plant": None, "contact": 0.30}
    # 左打者: rsjc(右肩)が MediaPipe の左肩に入る
    assert xyz[0, L_SHOULDER, 0] == header.index("rsjc_x")
    assert xyz.shape == (3, N_POINTS, 3) and np.isnan(xyz[:, NOSE]).all()


def test_drop_inconsistent_hitting_events():
    ev = {"foot_contact": 1.2, "foot_plant": 1.3, "contact": 1.25}
    out = obp.drop_inconsistent_hitting_events(ev)
    assert out == {"foot_contact": 1.2, "foot_plant": None, "contact": 1.25}
    assert obp.drop_inconsistent_hitting_events({"foot_contact": None, "foot_plant": 1.0, "contact": None}) == \
        {"foot_contact": None, "foot_plant": 1.0, "contact": None}


def _swing(**kw) -> obp.ObpSwing:
    n = kw.pop("n", 361)
    xyz = np.full((n, N_POINTS, 3), np.nan)
    # 右打者の構え(m)。x = 投手方向、y = 右打席の方向、z = 上。前足(左)が投手側
    pts = {
        L_SHOULDER: (0.15, 0.0, 1.5), R_SHOULDER: (-0.15, 0.0, 1.5),
        L_WRIST: (-0.2, 0.1, 1.3), R_WRIST: (-0.25, 0.1, 1.3),
        L_HIP: (0.1, 0.0, 1.0), R_HIP: (-0.1, 0.0, 1.0),
        L_KNEE: (0.3, 0.0, 0.5), R_KNEE: (-0.1, 0.0, 0.5),
        L_ANKLE: (0.5, 0.0, 0.1), R_ANKLE: (-0.3, 0.0, 0.1),
    }
    for j, v in pts.items():
        xyz[:, j] = v
    base = dict(session_swing="5_1", user="7", bats="R", speed_mph=70.0, height_m=1.8, mass_kg=80.0, age_yrs=20.0,
                level="college", t=np.arange(n) / 360, xyz=xyz,
                events={"foot_contact": 0.5, "foot_plant": 0.55, "contact": 0.65})
    base.update(kw)
    return obp.ObpSwing(**base)


def _turning_swing() -> obp.ObpSwing:
    """肩が回るスイング: 肩の見かけの幅が 0.6 秒まで 0.3m、そのあと 0.1 秒で −0.3m へ(幅 0.12m = 0.4倍 は 0.63 秒)。"""
    s = _swing()
    k = np.clip((s.t - 0.6) / 0.1, 0.0, 1.0)
    s.xyz[:, L_SHOULDER, 0] = 0.15 - 0.3 * k
    s.xyz[:, R_SHOULDER, 0] = -0.15 + 0.3 * k
    return s


def test_prepare_swing_features():
    pp = obp.prepare_pitch(_swing(), CONFIG, motion="batting")
    f = pp.features
    assert list(f) == list(BATTING_FEATURES)
    # ステップ幅 = 足首の x の差 0.8m ÷ 3D の体幹長 0.5m
    assert f["stride_length@foot_plant"] == pytest.approx(1.6, abs=1e-6)
    assert f["trunk_tilt@impact"] == pytest.approx(math.degrees(math.atan2(0.0, 0.5)), abs=1e-6)
    assert math.isnan(f["head_move"])  # OBP に頭の点はない
    # 足着地は接地(foot_contact)のイベント: 0.5 秒 → インパクト 0.65 秒 = 150ms(120Hz に間引いた添字の時刻の差)
    assert f["foot_plant_to_impact_ms"] == pytest.approx(150.0, abs=1000 / FS)
    # 肩が回らないので検出ルールでは見つからず、OBP のコンタクトで代用する
    assert pp.impact_source == "contact" and pp.events["impact"] == 0.65 and pp.events["contact"] == 0.65


def test_prepare_swing_impact_by_app_rule():
    """お手本のインパクトは、アプリと同じ検出ルール(肩の幅)を接地から当てた時刻(2026-12-17 ステップ8のレビュー)。"""
    pp = obp.prepare_pitch(_turning_swing(), CONFIG, motion="batting")
    assert pp.impact_source == "rule"
    assert pp.events["impact"] == pytest.approx(0.63, abs=2 / FS)  # 平滑化で角が丸まる分の余裕
    assert pp.events["impact"] == pytest.approx(pp.t[pp.index["impact"]])
    assert pp.events["contact"] == 0.65  # OBP のコンタクトは残す
    assert pp.features["foot_plant_to_impact_ms"] == pytest.approx((pp.events["impact"] - 0.5) * 1000, abs=1000 / FS)
    # 設定で OBP のコンタクトに戻せる
    cfg = copy.deepcopy(CONFIG)
    cfg["obp"]["impact_event_batting"] = "contact"
    pc = obp.prepare_pitch(_turning_swing(), cfg, motion="batting")
    assert pc.impact_source == "contact" and pc.events["impact"] == 0.65


def test_player_json_and_load_player_use_foot_plant_event(tmp_path):
    """選手 JSON の足着地は foot_plant_event(打撃は接地)。読み込みでそれを foot_plant にする(ステップ8のレビュー)。"""
    import json

    from build_references import player_json
    from formlab.compare import load_player

    pp = obp.prepare_pitch(_turning_swing(), CONFIG, motion="batting")
    d = player_json("b_0007", pp, CONFIG, "batting")
    assert d["foot_plant_event"] == "foot_contact" and d["impact_event"] == "rule"
    assert d["events_ms"]["foot_plant"] == 550.0 and d["events_ms"]["foot_contact"] == 500.0
    path = tmp_path / "b_0007.json"
    path.write_text(json.dumps(d), encoding="utf-8")
    pm = load_player(path, "batting")
    assert pm.events["foot_plant"] == pytest.approx(0.5)
    assert pm.key_times() == pytest.approx([0.5, pp.events["impact"]], abs=1e-3)

def test_prepare_swing_left_handed_same_2d_as_right():
    r = obp.prepare_pitch(_swing(), CONFIG, motion="batting")
    xyz_l = _swing().xyz.copy()
    xyz_l[..., 1] *= -1  # 左打者は鏡に映した位置にいる(読み込みで y を反転して右にそろえる)
    left = obp.prepare_pitch(_swing(bats="L", xyz=obp.mirror_left_handed(xyz_l, "L")), CONFIG, motion="batting")
    np.testing.assert_allclose(left.xy, r.xy, equal_nan=True)
    assert left.pitch.mirrored and not r.pitch.mirrored


def test_representative_swing_needs_events():
    a = _swing(session_swing="1_1", speed_mph=60.0)
    b = _swing(session_swing="1_2", speed_mph=70.0, events={"foot_contact": None, "foot_plant": None, "contact": 0.6})
    c = _swing(session_swing="1_3", speed_mph=80.0)
    # 足着地のある a・c の中央値 70 に近いのは同点なので先の a
    assert obp.representative_swing([a, b, c], "foot_contact") is a


def test_player_id_prefix():
    assert player_id("000005", "b") == "b_0005"


# ---------- 特徴量 ----------
def test_batting_features_missing_events_give_nan():
    xy = np.zeros((10, N_POINTS, 2))
    f = batting_features(xy, np.arange(10) / FS, None, None)
    assert all(math.isnan(v) for v in f.values())


def test_head_move_sign_and_scale():
    n = 40
    px = np.full((n, N_POINTS, 2), np.nan)
    px[:, NOSE, 0] = 500.0
    px[30:, NOSE, 0] = 560.0  # インパクトまでに 60px 前(画像の右)へ
    assert head_move(px, 120.0, 1, (0, 10), 35) == pytest.approx(0.5)
    # 投手方向が画像の左なら、右への移動は投手と反対(負)
    assert head_move(px, 120.0, -1, (0, 10), 35) == pytest.approx(-0.5)
    assert math.isnan(head_move(px, 120.0, 1, (0, 10), None))
    px[35, NOSE] = np.nan
    assert math.isnan(head_move(px, 120.0, 1, (0, 10), 35))


# ---------- インパクト(肩の幅) ----------
def test_shoulder_turn_sign_from_start_of_window():
    """速いスイング: 探す範囲の後半で幅が負になっても、範囲の最初の向きで符号を決める(2026-12-17 の修正)。"""
    xy = np.zeros((60, N_POINTS, 2))
    i = np.arange(60)
    # 最初 #0〜#9 は 50、そのあと 1コマ 10 ずつ狭まり、#15 で 0、そのあと負(最小 −50)
    xy[:, L_SHOULDER, 0] = np.clip(np.where(i < 10, 50.0, 50.0 - (i - 9) * 10.0), -50, None)
    # 探す範囲 30 コマの中央値は負(以前はここで符号を取り違えた)
    assert np.median(xy[:30, L_SHOULDER, 0]) < 0
    # 0.4倍 = 20: #12 で 20 → #12
    assert shoulder_turn(xy, 0, 60, 30, 0.4) == 12
    xy[:, L_SHOULDER, 0] *= -1  # 撮る向きが逆(幅が負から始まる)でも同じ
    assert shoulder_turn(xy, 0, 60, 30, 0.4) == 12


# ---------- 比較(キーフレームが2つ) ----------
def _bat_player(pid: str, fp: float, imp: float, knee_amp: float = 0.0) -> PlayerMotion:
    t = np.arange(0, 2.0 + 1e-9, 1 / FS)
    xy = np.full((len(t), N_POINTS, 2), np.nan)
    pts = {L_SHOULDER: (0.1, -1.0), R_SHOULDER: (-0.1, -1.0), L_HIP: (0.1, 0.0), R_HIP: (-0.1, 0.0),
           L_KNEE: (0.1, 0.8), L_ANKLE: (0.1, 1.6), R_ANKLE: (-0.1, 1.6)}
    for j, v in pts.items():
        xy[:, j] = v
    xy[:, L_KNEE, 0] += knee_amp * np.exp(-((t - imp) / 0.05) ** 2)
    return PlayerMotion(pid, t, xy, {"foot_contact": fp, "foot_plant": fp, "impact": imp}, BATTING.key_events)


def test_batting_mean_motion_and_align():
    cfg = copy.deepcopy(CONFIG)
    ps = [_bat_player("a", 1.0, 1.12, 0.3), _bat_player("b", 1.2, 1.36, 0.3)]
    mm = mean_motion(ps, 2, cfg, "batting")
    np.testing.assert_allclose(mm.knots, [0.0, 0.14])
    assert mm.key_events == ("foot_plant", "impact")
    tl = cfg["compare"]["timeline"]["batting"]
    assert mm.t[0] == pytest.approx(-tl["before_sec"]) and mm.t[-1] == pytest.approx(0.14 + tl["after_sec"], abs=1 / FS)
    # インパクトの膝の動きの山が共通の時間軸のインパクトに重なる
    assert abs(mm.t[np.nanargmax(mm.xy[:, L_KNEE, 0])] - 0.14) <= 1 / FS + 1e-9
    own = _bat_player("me", 0.8, 1.0)
    idx = {"foot_plant": int(round(0.8 * FS)), "impact": int(round(1.0 * FS))}
    al = align_rep(own.t, own.xy, idx, mm, cfg)
    assert al.t_common[idx["foot_plant"]] == pytest.approx(0.0, abs=1e-9)
    assert al.t_common[idx["impact"]] == pytest.approx(0.14, abs=1e-9)
    ph = phase_differences(al.t_common, own.xy, mm, cfg, "batting")
    assert list(ph) == ["スイング(足着地→インパクト)"]


def test_compare_features_batting_has_no_rankable_when_r_weak():
    from formlab.compare import RefStat

    ref = {k: RefStat(0.0, 1.0, 5, 20) for k in BATTING_FEATURES}
    corr = {k: {"r": 0.1, "n": 98} for k in BATTING_FEATURES}
    comps = compare_features([{k: 3.0 for k in BATTING_FEATURES}], ref, corr, CONFIG, "batting")
    assert [c.key for c in comps] == list(BATTING_FEATURES)  # 優先度がすべて 0 なので定義の順
    assert not any(c.rankable for c in comps)


def test_compare_features_notes_use_rep_counter():
    from formlab.compare import RefStat

    ref = {k: RefStat(0.0, 1.0, 5, 20) for k in BATTING_FEATURES}
    corr = {k: {"r": 0.1, "n": 98} for k in BATTING_FEATURES}
    reps = [{k: 3.0 for k in BATTING_FEATURES} for _ in range(3)]
    reps[1]["stride_length@foot_plant"] = math.nan
    c = {c.key: c for c in compare_features(reps, ref, corr, CONFIG, "batting")}["stride_length@foot_plant"]
    assert c.notes == ["1回で測れない"]


def test_motion_spec_matches_web_json():
    """Python の動作定義の名前・助数詞が、Web 側の正本(web/src/motions/*.json)と同じ。"""
    import json
    from pathlib import Path

    root = Path(__file__).resolve().parents[2] / "web" / "src" / "motions"
    for spec in (PITCHING, BATTING):
        js = json.loads((root / f"{spec.name}.json").read_text(encoding="utf-8"))
        assert (spec.label, spec.speed_label, spec.rep_counter) == (js["label"], js["speedLabel"], js["repCounter"])


def test_get_motion():
    assert get_motion("pitching") is PITCHING and get_motion(BATTING) is BATTING
    with pytest.raises(ValueError):
        get_motion("running")
