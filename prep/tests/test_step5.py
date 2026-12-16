"""ステップ5: 平滑化(Butterworth の前後両方向)・DTW・時間合わせ・体格の距離・比較の単体テスト(合成データ)。"""

import copy
import math

import numpy as np
import pytest

from config import CONFIG
from formlab import obp
from formlab.compare import (KEY_EVENTS, MeanMotion, PlayerMotion, RefStat, align_rep, body_distance, common_knots,
                             compare_features, mean_motion, rank_by_body, reference_stats, resample_to_common,
                             top_items)
from formlab.dtw import dtw, fill_nan, piecewise_time, segment_dtw
from formlab.features import PITCHING_FEATURES
from formlab.pose_io import L_ANKLE, L_HIP, L_KNEE, L_SHOULDER, N_POINTS, R_ANKLE, R_HIP, R_SHOULDER
from formlab.smoothing import (butter2_lowpass, butterworth_filtfilt, clean_points, filtfilt, lfilter, lfilter_zi,
                               smooth_series)

FS = 120.0


# ---------- Butterworth ----------
def test_butter2_coefficients_match_scipy():
    """scipy.signal.butter(2, 12/60) の値(scipy 1.x で計算した既知の値)と一致する。"""
    b, a = butter2_lowpass(12.0, FS)
    np.testing.assert_allclose(b, [0.06745527, 0.13491055, 0.06745527], atol=1e-7)
    np.testing.assert_allclose(a, [1.0, -1.1429805, 0.4128016], atol=1e-7)
    assert b.sum() / a.sum() == pytest.approx(1.0)  # 直流(止まっている点)の利得は 1


def test_butter2_rejects_bad_cutoff():
    with pytest.raises(ValueError):
        butter2_lowpass(60.0, FS)
    with pytest.raises(ValueError):
        butter2_lowpass(0.0, FS)


def test_lfilter_zi_gives_steady_state_for_constant():
    b, a = butter2_lowpass(12.0, FS)
    y = lfilter(b, a, np.full(50, 3.0), lfilter_zi(b, a) * 3.0)
    np.testing.assert_allclose(y, 3.0)


def test_filtfilt_keeps_constant_and_ramp():
    b, a = butter2_lowpass(12.0, FS)
    np.testing.assert_allclose(filtfilt(b, a, np.full(100, 5.0)), 5.0)
    ramp = np.arange(100, dtype=float)
    y = filtfilt(b, a, ramp)
    # 等速の動きは遅れも縮みもしない。端は延ばし方の影響で少しずれる(1コマあたりの移動量の 2% 未満)
    np.testing.assert_allclose(y[15:-15], ramp[15:-15], atol=1e-4)
    np.testing.assert_allclose(y, ramp, atol=0.02)


def test_filtfilt_has_no_lag_and_removes_fast_noise():
    t = np.arange(600) / FS
    slow = np.sin(2 * np.pi * 2 * t)  # 2Hz(体の動き)
    fast = 0.5 * np.sin(2 * np.pi * 40 * t)  # 40Hz(ガタつき)
    y = butterworth_filtfilt(slow + fast, t, 12.0)
    mid = slice(60, -60)
    # 遅れがない: 2Hz の成分の山の位置がずれない(相互相関の最大がずれ 0)
    lags = range(-5, 6)
    corr = [np.dot(np.roll(y, k)[mid], slow[mid]) for k in lags]
    assert list(lags)[int(np.argmax(corr))] == 0
    assert np.max(np.abs(y[mid] - slow[mid])) < 0.05


def test_butterworth_filtfilt_keeps_nan_and_filters_runs_separately():
    t = np.arange(40) / FS
    v = np.r_[np.full(15, 1.0), np.full(5, np.nan), np.full(20, 9.0)]
    y = butterworth_filtfilt(v, t, 12.0)
    assert np.isnan(y[15:20]).all()
    np.testing.assert_allclose(y[:15], 1.0)  # NaN をはさんだ後ろの値の影響を受けない
    np.testing.assert_allclose(y[20:], 9.0)


def test_butterworth_filtfilt_handles_dropped_frames():
    """コマ落ち(時刻の間隔が空く)があっても、等速の動きはそのまま残る。"""
    t = np.r_[np.arange(30), np.arange(33, 60)] / FS  # 3コマ分の空き
    v = 10 * t
    np.testing.assert_allclose(butterworth_filtfilt(v, t, 12.0), v, atol=0.02 * 10 / FS)


def test_butterworth_filtfilt_short_run():
    t = np.arange(3) / FS
    y = butterworth_filtfilt(np.array([1.0, 2.0, 3.0]), t, 12.0)
    assert np.isfinite(y).all()


def test_smooth_series_switch_and_config_default():
    assert CONFIG["smoothing"]["method"] == "butterworth"
    t = np.arange(50) / FS
    v = np.linspace(0, 1, 50)
    cfg = copy.deepcopy(CONFIG)
    cfg["smoothing"]["method"] = "one_euro"
    assert np.isfinite(smooth_series(v, t, cfg)).all()
    cfg["smoothing"]["method"] = "???"
    with pytest.raises(ValueError):
        smooth_series(v, t, cfg)


def test_clean_points_uses_butterworth():
    n = 60
    t = np.arange(n) / FS
    xy = np.zeros((n, 2, 2))
    xy[:, 0, 0] = 100 + 3 * (np.arange(n) % 2)  # 1コマごとに ±の揺れ(60Hz)
    vis = np.ones((n, 2))
    out = clean_points(xy, vis, t, CONFIG, smooth=True)
    assert np.std(out[10:-10, 0, 0]) < 0.1 * np.std(xy[10:-10, 0, 0])


# ---------- DTW ----------
def test_dtw_identical_is_diagonal():
    a = np.sin(np.linspace(0, 3, 20))
    cost, path = dtw(a, a)
    assert cost == pytest.approx(0.0)
    assert path == [(i, i) for i in range(20)]


def test_dtw_finds_time_stretch():
    """b は a を2倍にゆっくりした系列。a の i コマ目は b の 2i コマ目付近に対応する。"""
    a = np.sin(np.linspace(0, np.pi, 21))
    b = np.sin(np.linspace(0, np.pi, 41))
    _, path = dtw(a, b)
    assert path[0] == (0, 0) and path[-1] == (20, 40)
    for i, j in path:
        assert abs(j - 2 * i) <= 2


def test_dtw_band_limits_path():
    rng = np.random.default_rng(0)
    a, b = rng.normal(size=30), rng.normal(size=30)
    _, path = dtw(a, b, band=2)
    assert all(abs(i - j) <= 2 for i, j in path)


def test_dtw_rejects_nan():
    with pytest.raises(ValueError):
        dtw(np.array([0.0, np.nan]), np.array([0.0, 1.0]))


def test_piecewise_time_maps_knots_and_extrapolates_with_slope_one():
    t = np.array([-1.0, 0.0, 1.0, 2.0, 4.0, 5.0])
    out = piecewise_time(t, [0.0, 2.0, 4.0], [10.0, 11.0, 15.0])
    np.testing.assert_allclose(out, [9.0, 10.0, 10.5, 11.0, 15.0, 16.0])


def test_piecewise_time_rejects_unordered_knots():
    with pytest.raises(ValueError):
        piecewise_time(np.arange(3.0), [0.0, 2.0, 1.0], [0.0, 1.0, 2.0])


def test_fill_nan():
    x = fill_nan(np.array([np.nan, 1.0, np.nan, 3.0, np.nan]))
    np.testing.assert_allclose(x[:, 0], [1.0, 1.0, 2.0, 3.0, 3.0])


def test_segment_dtw_fixes_knots_and_outside_is_nan():
    a = np.sin(np.linspace(0, 2 * np.pi, 41))[:, None]
    b = np.sin(np.linspace(0, 2 * np.pi, 61))[:, None]
    j = segment_dtw(a, [5, 20, 35], b, [7, 30, 52], np.array([1.0]), 0.3)
    assert j[5] == pytest.approx(7) and j[20] == pytest.approx(30) and j[35] == pytest.approx(52)
    assert np.isnan(j[:5]).all() and np.isnan(j[36:]).all()
    assert np.all(np.diff(j[5:36]) >= 0)  # 時間は戻らない


# ---------- 体格の近さ ----------
def _index_entry(pid: str, h: float, w: float, **feats) -> dict:
    return {"id": pid, "height_m": h, "mass_kg": w, "features": feats}


def test_body_distance_formula():
    d = body_distance(1.80, 80.0, np.array([1.90, 1.80]), np.array([80.0, 90.0]), 0.1, 10.0)
    np.testing.assert_allclose(d, [1.0, 1.0])
    assert body_distance(1.8, 80, np.array([1.9]), np.array([90.0]), 0.1, 10.0)[0] == pytest.approx(math.sqrt(2))


def test_rank_by_body_orders_by_distance():
    index = [_index_entry("p_3", 1.95, 100), _index_entry("p_1", 1.70, 70), _index_entry("p_2", 1.80, 80)]
    ranked = rank_by_body(index, 1.68, 68)
    assert [p.id for p in ranked] == ["p_1", "p_2", "p_3"]
    assert ranked[0].distance < ranked[1].distance < ranked[2].distance


def test_reference_stats_mean_top_n_and_sd_top_m():
    index = [_index_entry(f"p_{i}", 1.70 + i / 100, 70 + i, x=float(v)) for i, v in enumerate([1, 3, 10, 20])]
    ranked = rank_by_body(index, 1.70, 70)
    st = reference_stats(ranked, n_mean=2, n_width=3, keys=["x"])["x"]
    assert st.mean == pytest.approx(2.0)  # 1 と 3 の平均
    assert st.sd == pytest.approx(np.std([1, 3, 10], ddof=1))
    assert (st.n_mean, st.n_width) == (2, 3)


def test_reference_stats_skips_missing():
    index = [_index_entry("p_0", 1.7, 70, x=None), _index_entry("p_1", 1.71, 71, x=2.0), _index_entry("p_2", 1.72, 72, x=4.0)]
    st = reference_stats(rank_by_body(index, 1.7, 70), 2, 3, keys=["x"])["x"]
    assert st.mean == pytest.approx(2.0) and st.n_mean == 1 and st.n_width == 2


# ---------- 比較 ----------
def _ref_all(mean: float = 0.0, sd: float = 1.0) -> dict:
    return {k: RefStat(mean, sd, 5, 20) for k in PITCHING_FEATURES}


def _corr(r: float) -> dict:
    return {k: {"r": r, "n": 100} for k in PITCHING_FEATURES}


def test_compare_features_z_and_no_diff():
    reps = [{k: 2.0 for k in PITCHING_FEATURES}, {k: 2.0 for k in PITCHING_FEATURES}]
    comps = {c.key: c for c in compare_features(reps, _ref_all(0.0, 4.0), _corr(0.3), CONFIG)}
    c = comps["trunk_tilt@ball_release"]
    assert c.z == pytest.approx(0.5) and c.no_diff and c.own_sd == pytest.approx(0.0)
    reps = [{k: 8.0 for k in PITCHING_FEATURES}]
    c = {c.key: c for c in compare_features(reps, _ref_all(0.0, 4.0), _corr(0.3), CONFIG)}["trunk_tilt@ball_release"]
    assert c.z == pytest.approx(2.0) and not c.no_diff
    assert math.isnan(c.own_sd)  # 1球ではばらつきは出さない
    assert c.priority == pytest.approx(0.3 * 2.0)


def test_compare_features_rankable_rules():
    reps = [{k: 3.0 for k in PITCHING_FEATURES}]
    corr = _corr(0.5)
    corr["stride_length@foot_plant"]["r"] = 0.1  # 関係が弱い
    comps = {c.key: c for c in compare_features(reps, _ref_all(), corr, CONFIG)}
    assert not comps["stride_length@foot_plant"].rankable
    assert comps["stride_length@foot_plant"].priority == 0.0
    assert not comps["elbow_angle@foot_plant"].rankable  # 参考の指標
    assert comps["trunk_tilt@ball_release"].rankable


def test_compare_features_sorted_by_priority_and_top_items():
    reps = [{k: 0.5 for k in PITCHING_FEATURES}]
    reps[0]["trunk_tilt@ball_release"] = 3.0
    reps[0]["front_knee_extension"] = -2.0
    corr = _corr(0.3)
    corr["front_knee_extension"]["r"] = -0.4
    comps = compare_features(reps, _ref_all(), corr, CONFIG)
    assert [c.key for c in comps[:2]] == ["trunk_tilt@ball_release", "front_knee_extension"]  # 0.9 > 0.8
    top = top_items(comps, 3)
    assert [c.key for c in top] == ["trunk_tilt@ball_release", "front_knee_extension"]  # ほかは差なし(|z| = 0.5)


def test_compare_features_repeat_issue():
    reps = [{k: v for k in PITCHING_FEATURES} for v in (0.0, 2.0, 4.0)]  # 標準偏差 2
    comps = {c.key: c for c in compare_features(reps, _ref_all(2.0, 3.0), _corr(0.3), CONFIG)}
    assert comps["stride_length@foot_plant"].repeat_issue  # 2 > 0.5 × 3
    comps = {c.key: c for c in compare_features(reps, _ref_all(2.0, 5.0), _corr(0.3), CONFIG)}
    assert not comps["stride_length@foot_plant"].repeat_issue  # 2 ≤ 0.5 × 5


# ---------- OBP のイベント ----------
def test_drop_inconsistent_events():
    ev = {"peak_knee_height": 0.5, "foot_contact": 1.21, "foot_plant": 1.22, "ball_release": 1.15}
    out = obp.drop_inconsistent_events(ev)
    assert out["foot_contact"] is None and out["foot_plant"] is None and out["ball_release"] == 1.15
    ok = {"peak_knee_height": 0.5, "foot_contact": 0.9, "foot_plant": 0.95, "ball_release": 1.1}
    assert obp.drop_inconsistent_events(ok) == ok


# ---------- お手本の平均骨格と時間合わせ ----------
def _player(pid: str, pk: float, fp: float, br: float, knee_amp: float = 0.0) -> PlayerMotion:
    """足着地で前足の膝が曲がる合成の選手(120Hz、0〜2 秒)。"""
    t = np.arange(0, 2.0 + 1e-9, 1 / FS)
    xy = np.full((len(t), N_POINTS, 2), np.nan)
    pts = {L_SHOULDER: (0.1, -1.0), R_SHOULDER: (-0.1, -1.0), L_HIP: (0.1, 0.0), R_HIP: (-0.1, 0.0),
           L_KNEE: (0.1, 0.8), L_ANKLE: (0.1, 1.6), R_ANKLE: (-0.1, 1.6)}
    for j, v in pts.items():
        xy[:, j] = v
    # 足着地で前足の膝が前に出る(膝角度が変わる)
    bump = np.exp(-((t - fp) / 0.05) ** 2)
    xy[:, L_KNEE, 0] += knee_amp * bump
    return PlayerMotion(pid, t, xy, {"peak_knee_height": pk, "foot_plant": fp, "ball_release": br})


def test_key_times_rejects_unordered():
    assert _player("a", 0.5, 1.0, 1.2).key_times() == [0.5, 1.0, 1.2]
    assert _player("a", 0.5, 1.3, 1.2).key_times() is None


def test_common_knots_and_resample():
    p1, p2 = _player("a", 0.4, 1.0, 1.1), _player("b", 0.6, 1.2, 1.4)
    knots = common_knots([p1, p2])
    np.testing.assert_allclose(knots, [-0.6, 0.0, 0.15])
    grid = np.arange(-0.9, 0.5, 1 / FS)
    r = resample_to_common(p1, knots, grid)
    assert np.isfinite(r[:, L_HIP, 0]).all()
    np.testing.assert_allclose(r[:, L_HIP, 0], 0.1)


def test_mean_motion_aligns_keyframe_peaks():
    """足着地の時刻が違う2人でも、共通の時間軸では膝の動きの山が足着地(0)に重なる。"""
    cfg = copy.deepcopy(CONFIG)
    ps = [_player("a", 0.4, 1.0, 1.1, 0.3), _player("b", 0.6, 1.2, 1.4, 0.3)]
    mm = mean_motion(ps, 2, cfg)
    assert isinstance(mm, MeanMotion)
    peak_t = mm.t[np.nanargmax(mm.xy[:, L_KNEE, 0])]
    assert abs(peak_t) <= 1 / FS + 1e-9
    assert mm.count.max() == 2 and mm.ids == ["a", "b"]


def test_align_rep_keyframe_maps_own_keyframes_to_common_knots():
    cfg = copy.deepcopy(CONFIG)
    ps = [_player("a", 0.4, 1.0, 1.1, 0.3), _player("b", 0.6, 1.2, 1.4, 0.3)]
    mm = mean_motion(ps, 2, cfg)
    own = _player("me", 0.3, 1.3, 1.5, 0.3)
    idx = {k: int(round(own.events[k] * FS)) for k in KEY_EVENTS}
    al = align_rep(own.t, own.xy, idx, mm, cfg)
    for k, knot in zip(KEY_EVENTS, mm.knots):
        assert al.t_common[idx[k]] == pytest.approx(knot, abs=1e-9)
    assert al.method == "keyframe"
    np.testing.assert_allclose(al.t_common, al.t_keyframe)


def test_align_rep_needs_foot_plant():
    cfg = copy.deepcopy(CONFIG)
    mm = mean_motion([_player("a", 0.4, 1.0, 1.1)], 1, cfg)
    own = _player("me", 0.3, 1.3, 1.5)
    with pytest.raises(ValueError):
        align_rep(own.t, own.xy, {"peak_knee_height": 36, "foot_plant": None, "ball_release": 180}, mm, cfg)
