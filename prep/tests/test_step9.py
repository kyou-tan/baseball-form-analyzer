"""ステップ9: 3D 座標での骨盤・肩の開きと捻じれ(formlab/rotation3d.py)の単体テスト(合成データ)。"""

import math

import numpy as np
import pytest

from config import CONFIG
from formlab.features import BATTING_FEATURES, PITCHING_FEATURES, batting_features, pitching_features
from formlab.motions import BATTING, PITCHING
from formlab.pose_io import L_HIP, L_SHOULDER, N_POINTS, R_HIP, R_SHOULDER
from formlab.rotation3d import (ROTATION_FEATURES, clean_world, line_angle, mediapipe_to_obp, rotation_features,
                                rotation_series, wrap_deg)


def body(pelvis_deg: float, shoulder_deg: float, yaw_deg: float = 0.0, n: int = 1) -> np.ndarray:
    """OBP の向きの合成の体 (n, 33, 3): 骨盤の線・肩の線を水平面で指定の角度に置き、全体を鉛直軸まわりに yaw 回す。"""
    xyz = np.full((n, N_POINTS, 3), np.nan)
    for (r, l, deg, half, z) in ((R_HIP, L_HIP, pelvis_deg, 0.1, 0.0), (R_SHOULDER, L_SHOULDER, shoulder_deg, 0.18, 0.5)):
        a = math.radians(deg + yaw_deg)
        d = np.array([math.cos(a), math.sin(a), 0.0]) * half
        xyz[:, r] = np.array([0, 0, z]) - d
        xyz[:, l] = np.array([0, 0, z]) + d
    return xyz


def test_wrap_deg():
    assert wrap_deg(190) == pytest.approx(-170)
    assert wrap_deg(-190) == pytest.approx(170)
    assert wrap_deg(180) == pytest.approx(180)
    assert wrap_deg(-180) == pytest.approx(180)
    assert wrap_deg(0) == pytest.approx(0)
    assert math.isnan(wrap_deg(float("nan")))


def test_line_angle_and_series():
    s = rotation_series(body(40, -15))
    assert s["pelvis"][0] == pytest.approx(40)
    assert s["shoulder"][0] == pytest.approx(-15)
    assert s["separation"][0] == pytest.approx(55)
    # 右 → 左 の向き: 左腰が投球方向(+X)にあれば 0°
    xyz = body(0, 0)
    assert xyz[0, L_HIP, 0] > xyz[0, R_HIP, 0]
    assert line_angle(xyz, R_HIP, L_HIP)[0] == pytest.approx(0)


def test_separation_is_unchanged_by_camera_yaw():
    """カメラが鉛直軸まわりにずれると開きは同じだけずれるが、捻じれは変わらない。"""
    base = rotation_series(body(30, 5))
    for yaw in (-10, 10, 25):
        s = rotation_series(body(30, 5, yaw))
        assert s["pelvis"][0] == pytest.approx(30 + yaw)
        assert s["shoulder"][0] == pytest.approx(5 + yaw)
        assert s["separation"][0] == pytest.approx(base["separation"][0])
    # 180° をまたいでも捻じれは (−180, 180] の小さい側
    s = rotation_series(body(170, 160, 15))
    assert s["separation"][0] == pytest.approx(10)


def test_mediapipe_to_obp_axes():
    w = np.zeros((1, N_POINTS, 3))
    w[0, 0] = [0.1, -0.2, 0.3]  # 右 0.1・上 0.2・奥 0.3
    o = mediapipe_to_obp(w, 1)
    assert o[0, 0] == pytest.approx([0.1, 0.3, 0.2])
    # 画像を反転した(反対側から見た)ときは、横と奥行きが反転する(鉛直軸まわりの 180° 回転 = 右手系のまま)
    o = mediapipe_to_obp(w, -1)
    assert o[0, 0] == pytest.approx([-0.1, -0.3, 0.2])
    with pytest.raises(ValueError):
        mediapipe_to_obp(w, 0)


def test_mediapipe_chest_toward_camera_is_closed():
    """三塁側のカメラに胸を向けた右投手(左腰が画像の右、両腰が同じ奥行き)は骨盤の開き 0°。
    左腰がカメラから遠ざかる(奥へ)と、投球方向へ開いた向き(正)。"""
    w = np.full((1, N_POINTS, 3), np.nan)
    w[0, L_HIP], w[0, R_HIP] = [0.1, 0, 0], [-0.1, 0, 0]
    w[0, L_SHOULDER], w[0, R_SHOULDER] = [0.15, -0.5, 0], [-0.15, -0.5, 0]
    s = rotation_series(mediapipe_to_obp(w, 1))
    assert s["pelvis"][0] == pytest.approx(0)
    w[0, L_HIP, 2], w[0, R_HIP, 2] = 0.1, -0.1
    s = rotation_series(mediapipe_to_obp(w, 1))
    assert s["pelvis"][0] == pytest.approx(45)
    assert s["separation"][0] == pytest.approx(45)


def test_clean_world_masks_and_interpolates():
    n = 12
    t = np.arange(n) / 120
    w = np.zeros((n, N_POINTS, 3))
    w[:, L_HIP, 0] = np.arange(n) * 0.01
    vis = np.ones((n, N_POINTS))
    vis[5, L_HIP] = 0.1  # 欠損扱い → 前後から線形補間
    out = clean_world(w, vis, t, CONFIG, smooth=False)
    assert out[5, L_HIP, 0] == pytest.approx(0.05)
    # 使わない点は NaN
    assert np.isnan(out[:, 0]).all()
    # 平滑化しても一定の値は変わらない(x・y・z のどれも)
    w[:, R_SHOULDER] = [0.2, -0.5, 0.1]
    sm = clean_world(w, vis, t, CONFIG)
    assert np.allclose(sm[:, R_SHOULDER], [0.2, -0.5, 0.1], atol=1e-9)


def test_rotation_features_in_feature_lists():
    for feats in (PITCHING_FEATURES, BATTING_FEATURES):
        for k, (label, unit, mode) in ROTATION_FEATURES.items():
            assert feats[k] == (label, unit, mode)
            assert mode == "reference" and unit == "度"
    assert list(PITCHING.features)[-3:] == list(ROTATION_FEATURES)
    assert list(BATTING.features)[-3:] == list(ROTATION_FEATURES)
    xyz = body(20, 0, n=5)
    rot = rotation_features(xyz, 2)
    assert rot["hip_shoulder_separation@foot_plant"] == pytest.approx(20)
    assert all(math.isnan(v) for v in rotation_features(xyz, None).values())
    # 3D がないとき(rotation を省く)は NaN
    xy = np.zeros((5, N_POINTS, 2))
    t = np.arange(5) / 120
    f = pitching_features(xy, t, 1, 3)
    assert all(math.isnan(f[k]) for k in ROTATION_FEATURES)
    f = pitching_features(xy, t, 1, 3, rot)
    assert f["pelvis_rotation@foot_plant"] == pytest.approx(20)
    f = batting_features(xy, t, 1, 3, rotation=rot)
    assert f["shoulder_rotation@foot_plant"] == pytest.approx(0)


def test_3d_features_have_no_reference_diff():
    """3D の開き・捻じれはお手本との差(z)を出さない(ステップ9a・9b のレビュー)。"""
    from formlab.compare import RefStat, compare_features
    from formlab.rotation3d import NO_REFERENCE_DIFF, NO_REFERENCE_DIFF_NOTE

    assert NO_REFERENCE_DIFF == {"pelvis_rotation@foot_plant", "shoulder_rotation@foot_plant", "hip_shoulder_separation@foot_plant"}
    feats = {k: 10.0 for k in PITCHING.features}
    ref = {k: RefStat(mean=0.0, sd=5.0, n_mean=5, n_width=20) for k in PITCHING.features}
    comps = {c.key: c for c in compare_features([feats, feats], ref, {}, CONFIG, PITCHING)}
    for k in NO_REFERENCE_DIFF:
        assert math.isnan(comps[k].z) and not comps[k].no_diff
        assert NO_REFERENCE_DIFF_NOTE in comps[k].notes
        assert comps[k].own_mean == pytest.approx(10.0)
    assert comps["trunk_tilt@foot_plant"].z == pytest.approx(2.0)  # 2D の指標はこれまでどおり z を出す
