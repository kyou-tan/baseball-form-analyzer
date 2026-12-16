"""ステップ3: 1球の分割・キーフレーム検出・正解との比較の単体テスト(合成データ)。"""

import copy

import numpy as np
import pytest

from config import CONFIG
from formlab.evaluate import TruthRep, load_truth, score_keyframes, score_segments
from formlab.keyframes import detect_keyframes, shoulder_turn, velocity
from formlab.plots import analyze
from formlab.pose_io import (L_ANKLE, L_HEEL, L_HIP, L_KNEE, L_SHOULDER, L_WRIST, NOSE, R_ANKLE, R_HIP, R_SHOULDER,
                             R_WRIST, PoseData)
from formlab.segment import Segment, despike, find_segments, moving_mean, still_runs, stage2_range


# ---------- 分割 ----------
def test_despike_removes_back_and_forth_only():
    track = np.array([[0, 0], [0, 0], [100, 0], [0, 0], [0, 0]], dtype=float)  # A→B→A
    assert np.isnan(despike(track, 50)[2]).all()
    moving = np.array([[0, 0], [0, 0], [100, 0], [200, 0], [200, 0]], dtype=float)  # A→B→C は本当の動き
    assert not np.isnan(despike(moving, 50)).any()


def test_moving_mean_ignores_nan_but_needs_half():
    t = np.arange(5) * 0.1
    x = np.array([1.0, np.nan, 3.0, np.nan, np.nan])
    m = moving_mean(x, t, 0.2)  # 前後 0.1 秒 = 3 点
    assert m[0] == pytest.approx(1.0)  # [1, nan] → 半分が有効
    assert np.isnan(m[2])  # [nan, 3, nan] は3分の1しか有効でないので NaN
    assert m[1] == pytest.approx(2.0)  # [1, nan, 3] は3分の2が有効
    assert np.isnan(m[4])  # [nan, nan] は NaN


def test_still_runs():
    t = np.arange(10) * 0.1
    quiet = np.array([1, 1, 1, 1, 1, 1, 0, 1, 1, 0], dtype=bool)
    assert still_runs(t, quiet, 0.5) == [(0, 5)]  # 0.0〜0.5 秒(6点)だけが 0.5 秒以上
    assert still_runs(t, quiet, 0.1) == [(0, 5), (7, 8)]


def _activity(t, bursts, base=1.0):
    """静止(base)の中に、(中心の秒, 高さ) の山を置いた動きの系列。"""
    a = np.full(len(t), base)
    for c, h in bursts:
        a += h * np.exp(-((t - c) / 0.15) ** 2)
    return a


def test_find_segments_two_reps_and_edges():
    t = np.arange(0, 20, 0.1)
    act = _activity(t, [(0.2, 20), (5, 20), (10, 20), (19.9, 20)])  # 両端の山は外す
    segs, med = find_segments(t, act, np.arange(len(t)) * 12, CONFIG)
    ok = [s for s in segs if s.accepted]
    assert med == pytest.approx(1.0, abs=0.01)
    assert [round(t[s.peak], 1) for s in ok] == [5.0, 10.0]
    assert all(s.start_t < t[s.peak] < s.end_t for s in ok)
    assert [s.reason for s in segs if not s.accepted] == ["前に静止区間がない(動画の始め)", "後に静止区間がない(動画の終わり)"]


def test_find_segments_accepts_rep_running_to_video_end():
    # 投げ終わって止まらずに動き続けたまま動画が終わる(901.mp4 の形)。山から終わりまで 0.5 秒以上なら採用
    t = np.arange(0, 6, 0.1)
    act = _activity(t, [(3.0, 20)])
    act[t > 3.5] = 4.0  # 投げたあとも静止の基準(中央値の2倍)を超えて動き続ける
    segs, _ = find_segments(t, act, np.arange(len(t)), CONFIG)
    assert [(round(t[s.peak], 1), s.accepted) for s in segs] == [(3.0, True)]
    assert segs[0].end_frame == len(t) - 1


def test_find_segments_merges_bursts_without_still_between():
    t = np.arange(0, 10, 0.1)
    act = _activity(t, [(4.0, 20), (4.4, 20)])  # 間は 0.5 秒の静止に満たない
    segs, _ = find_segments(t, act, np.arange(len(t)), CONFIG)
    assert len([s for s in segs if s.accepted]) == 1


def test_find_segments_low_peak_rejected():
    t = np.arange(0, 10, 0.1)
    act = _activity(t, [(5.0, 4.5)])  # 5倍を少し超えるだけ(山 5.5)
    cfg = copy.deepcopy(CONFIG)
    cfg["segment"]["min_peak_factor"] = 8.0
    segs, _ = find_segments(t, act, np.arange(len(t)), cfg)
    assert len(segs) == 1 and not segs[0].accepted and "山が低い" in segs[0].reason


def test_find_segments_lost_then_still_is_ok_but_lost_then_end_is_not():
    t = np.arange(0, 12, 0.1)
    act = _activity(t, [(4.0, 20), (9.5, 20)])
    act[(t > 4.5) & (t < 5.3)] = np.nan  # 投げ終わりに手首を見失い、その後は静止 → 採用
    act[t > 10.0] = np.nan  # 最後は見失ったまま動画が終わる → 除外
    segs, _ = find_segments(t, act, np.arange(len(t)), CONFIG)
    assert [(round(t[s.peak], 1), s.accepted) for s in segs] == [(4.0, True), (9.5, False)]
    assert segs[1].reason == "後に静止区間がない(見失った区間の前)"


def test_find_segments_rejects_body_size_change():
    t = np.arange(0, 12, 0.1)
    act = _activity(t, [(4.0, 20), (8.0, 20)])
    size = np.full(len(t), 100.0)
    size[(t > 7.0) & (t < 9.0)] = 200.0  # 2つ目はカメラに近づいている
    segs, _ = find_segments(t, act, np.arange(len(t)), CONFIG, size)
    assert [s.accepted for s in segs] == [True, False]
    assert "体の大きさが違う" in segs[1].reason


def test_stage2_range_clips_to_video():
    seg = Segment(i0=0, i1=1, peak=0, start_frame=100, end_frame=400, peak_frame=200,
                  start_t=0, end_t=1, peak_ratio=10, accepted=True, reason="")
    cfg = copy.deepcopy(CONFIG)
    cfg["segment"]["stage2_before_sec"] = 1.0
    cfg["segment"]["stage2_after_sec"] = 0.5
    assert stage2_range(seg, 120, 10_000, cfg) == (0, 460)  # 前は 120 コマ戻ると負なので 0
    assert stage2_range(seg, 120, 420, cfg) == (0, 419)


# ---------- キーフレーム ----------
def synthetic_pitch(direction=1, fps=120.0):
    """右投げの投球の合成データ。足上げ最高点 #100、足着地 #160、リリース(手首の前向きの速さ最大)#175。

    y は下が正、単位は px。体幹長(スケール)は 100px。direction=-1 なら画像の左へ投げる。
    """
    n = 260
    i = np.arange(n, dtype=float)
    t = i / fps
    xy = np.zeros((n, 33, 2))
    hip_x = np.where(i < 120, 500.0, 500.0 + np.minimum(i - 120, 40) * 2.0)  # 踏み出しで腰が前へ
    xy[:, L_HIP] = xy[:, R_HIP] = np.stack([hip_x, np.full(n, 500.0)], axis=1)
    xy[:, L_SHOULDER] = xy[:, R_SHOULDER] = np.stack([hip_x, np.full(n, 400.0)], axis=1)
    xy[:, NOSE] = np.stack([hip_x, np.full(n, 370.0)], axis=1)
    xy[:, R_ANKLE] = [480.0, 700.0]
    # 左膝: #100 で最も高い(y 最小)
    knee_y = 600.0 - 120.0 * np.exp(-((i - 100) / 25.0) ** 2)
    xy[:, L_KNEE] = np.stack([hip_x, knee_y], axis=1)
    # 左足首: #60〜#160 で上がって前へ進み、#160 で着地して止まる
    lift = np.clip(np.sin(np.pi * (i - 60) / 100), 0, None) * ((i >= 60) & (i <= 160))
    ank_x = 520.0 + np.clip((i - 100) / 60, 0, 1) * 150.0
    ank_y = 700.0 - 100.0 * lift
    xy[:, L_ANKLE] = np.stack([ank_x, ank_y], axis=1)
    xy[:, L_HEEL] = xy[:, L_ANKLE] + [-10.0, 5.0]
    # 右手首: 後ろから前へ振る。前向きの速さが #175 で最大
    wrist_x = 440.0 + 300.0 / (1 + np.exp(-(i - 175) / 4.0))
    xy[:, R_WRIST] = np.stack([wrist_x, np.full(n, 380.0)], axis=1)
    xy[:, L_WRIST] = np.stack([hip_x + 30.0, np.full(n, 420.0)], axis=1)
    if direction == -1:
        xy[..., 0] = 1920.0 - xy[..., 0]
    vis = np.ones((n, 33))
    return PoseData(
        frame=np.arange(1000, 1000 + n), t_file=t * 4, t_real=t, xy=xy, z=np.zeros((n, 33)), vis=vis,
        world=np.zeros((n, 33, 3)), detected=np.ones(n, dtype=bool), width=1920, height=1080,
        meta={"source": {"capture_fps": fps, "file_fps": 30.0, "frame_count": 5000}},
    )


def test_velocity_central_difference():
    t = np.arange(4) * 0.5
    track = np.stack([t * 2, np.zeros(4)], axis=1)
    assert np.allclose(velocity(track, t)[:, 0], 2.0)


@pytest.mark.parametrize("direction", [1, -1])
def test_detect_keyframes_pitching(direction):
    pose = synthetic_pitch(direction)
    kf = detect_keyframes(pose, "pitching", CONFIG)
    assert kf.direction == direction
    assert kf.scale == pytest.approx(100, rel=0.02)
    assert kf.peak_knee == pytest.approx(1100, abs=2)
    assert kf.foot_plant == pytest.approx(1160, abs=4)
    assert kf.release == pytest.approx(1175, abs=2)
    assert kf.wrist_passes_head is not None and kf.foot_plant <= kf.wrist_passes_head <= kf.release + 20
    assert kf.notes == []


@pytest.mark.parametrize("sign", [1, -1])
def test_detect_keyframes_batting_uses_shoulder_turn(sign):
    pose = synthetic_pitch()
    # 打撃: 両手首を一緒に振る(基準 = 速さ最大 #175)
    pose.xy[:, L_WRIST] = pose.xy[:, R_WRIST] + [-15.0, 10.0]
    # 両肩の見かけの幅: #170 まで 60px、その後 1コマ 4px ずつ狭まる → 最大の 0.4倍(24px)は #179
    i = np.arange(pose.n)
    width = np.where(i < 170, 60.0, 60.0 - (i - 170) * 4.0) * sign
    pose.xy[:, L_SHOULDER, 0] = pose.xy[:, R_SHOULDER, 0] + width
    kf = detect_keyframes(pose, "batting", CONFIG)
    assert kf.impact == pytest.approx(1179, abs=4)  # 平滑化(One Euro)で数コマ遅れる
    assert kf.release is None and kf.foot_plant == pytest.approx(1160, abs=4)


@pytest.mark.parametrize("sign", [1, -1])
def test_shoulder_turn_exact(sign):
    xy = np.zeros((60, 33, 2))
    i = np.arange(60)
    xy[:, L_SHOULDER, 0] = np.where(i < 20, 50.0 + i, 70.0 - (i - 20) * 5.0) * sign  # 最大 70(#19 と #20)
    # 0.4倍 = 28。#28 で 30、#29 で 25 → 28 に近い #28
    assert shoulder_turn(xy, 0, 60, 30, 0.4) == 28
    assert shoulder_turn(xy, 0, 25, 30, 0.4) is None  # 探す範囲の外


def test_shoulder_turn_not_found():
    xy = np.zeros((50, 33, 2))
    xy[:, L_SHOULDER, 0] = 60.0  # 幅が狭まらない
    assert shoulder_turn(xy, 0, 50, 20, 0.4) is None
    xy[:, L_SHOULDER, 0] = np.nan
    assert shoulder_turn(xy, 0, 50, 20, 0.4) is None


def test_detect_keyframes_unknown_motion():
    with pytest.raises(ValueError):
        detect_keyframes(synthetic_pitch(), "running", CONFIG)


def test_analyze_uses_plant_for_scale_and_direction():
    """足着地を渡すと、スケールは着地より前で測り、向きは構え→着地で決める(設計書どおり)。"""
    pose = synthetic_pitch()
    # 着地の後に、腰が大きく後ろへ戻り、体も大きく映る(人が近づくなど)ようにする
    after = pose.frame >= 1200
    pose.xy[after, :, 0] -= 400.0
    pose.xy[after, :, 1] = 500.0 + (pose.xy[after, :, 1] - 500.0) * 2.0
    simple = analyze(pose, CONFIG)
    assert simple.direction == -1  # 簡易版(範囲の最初と最後)は向きを誤る
    a = analyze(pose, CONFIG, plant_frame=1160)
    assert a.direction == 1
    assert a.scale == pytest.approx(100, rel=0.02)
    assert a.frame[a.scale_window[1] - 1] <= 1160
    with pytest.raises(ValueError):
        analyze(pose, CONFIG, plant_frame=999)


# ---------- 正解との比較 ----------
def test_load_truth(tmp_path):
    p = tmp_path / "889.csv"
    p.write_text("﻿rep,start,end,peak_knee,foot_plant,release,impact,memo\n"
                 "1,1000,1170,1092,#1120,1132,,\n\n2,1500,1660,,1618,1630,,見えにくい\n", encoding="utf-8")
    reps = load_truth(p)
    assert [r.rep for r in reps] == [1, 2]
    assert reps[0].keyframes == {"peak_knee": 1092, "foot_plant": 1120, "release": 1132, "impact": None}
    assert reps[1].keyframes["peak_knee"] is None and reps[1].memo == "見えにくい"


def test_load_truth_rejects_bad_rows(tmp_path):
    p = tmp_path / "x.csv"
    p.write_text("rep,start,end\n1,100,\n", encoding="utf-8")
    with pytest.raises(ValueError):
        load_truth(p)
    p.write_text("rep,start,end\n1,100,50\n", encoding="utf-8")
    with pytest.raises(ValueError):
        load_truth(p)


def _seg(a, b):
    return Segment(i0=0, i1=0, peak=0, start_frame=a, end_frame=b, peak_frame=a, start_t=0, end_t=0,
                   peak_ratio=10, accepted=True, reason="")


def _truth(*spans):
    return [TruthRep(rep=k + 1, start=a, end=b, keyframes={}) for k, (a, b) in enumerate(spans)]


def test_score_segments_match_miss_false():
    truth = _truth((100, 200), (500, 600), (900, 1000))
    segs = [_seg(150, 260), _seg(520, 580), _seg(1500, 1600)]
    sc = score_segments(segs, truth, [(0, 300), (400, 590), (1400, 1700)])
    assert sc.matches == [(0, 0), (1, 1)]
    assert sc.missed == [2] and sc.false == [2] and not sc.passed
    assert [ti for ti, _ in sc.not_covered] == [1]  # 2球目の終わり 600 が 2段目の範囲 590 を超える


def test_score_segments_one_detection_per_truth():
    truth = _truth((100, 200), (300, 400))
    sc = score_segments([_seg(90, 410)], truth)  # 1つの検出が2球にまたがる → 片方は見逃し
    assert len(sc.matches) == 1 and len(sc.missed) == 1 and not sc.false


def test_score_keyframes_tolerance():
    truth = [TruthRep(rep=1, start=0, end=0, keyframes={"foot_plant": 1000, "release": 1100, "peak_knee": None}),
             TruthRep(rep=2, start=0, end=0, keyframes={"foot_plant": 2000, "release": 2100, "peak_knee": None})]
    found = {1: {"foot_plant": 1008, "release": 1101}, 2: {"foot_plant": 1991, "release": None}}
    ks = score_keyframes(found, truth, 120.0, 2 / 30 * 1000, 2 / 120 * 1000)
    assert ks.summary("foot_plant")[:3] == (2, 1, 0)  # +8 は基準内(66.7ms)、-9 は外
    assert ks.summary("release")[:3] == (2, 1, 1)  # 検出なしは基準外
    assert "peak_knee" not in ks.rows  # 正解が空欄の列は採点しない
    assert not ks.passed
    alias = score_keyframes({1: {"wrist_passes_head": 1100}}, truth[:1], 120.0, 66.7, 16.7,
                            names=("release",), alias={"release": "wrist_passes_head"})
    assert alias.passed and "release(wrist_passes_head)" in alias.rows
