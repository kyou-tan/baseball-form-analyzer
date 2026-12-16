"""ステップ4: OBP の前処理・特徴量・相関の単体テスト(合成データ。OBP の元データは使わない)。"""

import copy
import csv
import io
import math
import zipfile

import numpy as np
import pytest

from build_references import player_id
from config import CONFIG
from formlab import obp
from formlab.features import PITCHING_FEATURES, fisher_ci95, pearson, pitching_features, stride_length
from formlab.pose_io import (L_ANKLE, L_ELBOW, L_HIP, L_KNEE, L_SHOULDER, L_WRIST, N_POINTS, R_ANKLE, R_ELBOW, R_HIP,
                             R_KNEE, R_SHOULDER, R_WRIST)


# ---------- 合成データ ----------
def _standing_xyz(n: int) -> np.ndarray:
    """(n, 33, 3) 右投手の構えに近い静止姿勢(m)。x = 本塁方向、y = 一塁方向、z = 上。"""
    xyz = np.full((n, N_POINTS, 3), np.nan)
    pts = {
        L_SHOULDER: (0.15, 0.0, 1.5), R_SHOULDER: (-0.15, 0.0, 1.5),
        L_ELBOW: (0.3, 0.0, 1.25), R_ELBOW: (-0.3, -0.1, 1.25),
        L_WRIST: (0.35, 0.0, 1.0), R_WRIST: (-0.35, -0.1, 1.0),
        L_HIP: (0.1, 0.0, 1.0), R_HIP: (-0.1, 0.0, 1.0),
        L_KNEE: (0.1, 0.0, 0.5), R_KNEE: (-0.1, 0.0, 0.5),
        L_ANKLE: (0.1, 0.0, 0.1), R_ANKLE: (-0.1, 0.0, 0.1),
    }
    for j, v in pts.items():
        xyz[:, j] = v
    return xyz


def _pitch(**kw) -> obp.ObpPitch:
    n = kw.pop("n", 361)
    base = dict(session_pitch="1_1", user="7", throws="R", speed_mph=80.0, height_m=1.8, mass_kg=80.0, age_yrs=20.0,
                level="college", t=np.arange(n) / 360, xyz=_standing_xyz(n),
                events={"peak_knee_height": 0.2, "foot_contact": 0.48, "foot_plant": 0.5, "max_external_rotation": 0.6,
                        "ball_release": 0.65, "max_internal_rotation": 0.7})
    base.update(kw)
    return obp.ObpPitch(**base)


def _landmark_csv(rows_per_pitch: dict[str, int], blank_fp: bool = False) -> tuple[list[str], list[list[str]]]:
    header = ["session_pitch", "time"]
    for name in ["rear_ankle_jc", "rear_hip", "elbow_jc", "hand_jc", "rear_knee_jc", "shoulder_jc", "wrist_jc",
                 "lead_ankle_jc", "lead_hip", "glove_elbow_jc", "glove_hand_jc", "lead_knee_jc", "glove_shoulder_jc",
                 "glove_wrist_jc"]:
        header += [f"{name}_{a}" for a in "xyz"]
    header += list(obp.EVENT_COLUMNS.values())
    rows = []
    for key, n in rows_per_pitch.items():
        for i in range(n):
            row = [key, f"{i / 360:.4f}"]
            for c in header[2:-6]:
                # 各点の x に点の番号のような値を入れ、どの列がどの点に入ったか確かめられるようにする
                name, axis = c.rsplit("_", 1)
                v = {"x": float(header.index(c)), "y": 0.5, "z": 1.0 + i}[axis]
                row.append(str(v))
            row += ["0.1", "" if blank_fp else "0.2", "" if blank_fp else "0.25", "0.3", "0.35", "0.4"]
            rows.append(row)
    return header, rows


# ---------- 読み込み ----------
def test_parse_landmark_rows_maps_throwing_side_to_right():
    header, rows = _landmark_csv({"5_1": 3})
    t, xyz, ev = obp.parse_landmark_rows(header, rows)
    assert t.tolist() == pytest.approx([0, 1 / 360, 2 / 360], abs=1e-4)
    assert xyz.shape == (3, N_POINTS, 3)
    assert xyz[0, R_SHOULDER, 0] == header.index("shoulder_jc_x")  # 投げ腕側 → 右
    assert xyz[0, L_SHOULDER, 0] == header.index("glove_shoulder_jc_x")  # グラブ側 → 左
    assert xyz[0, L_HIP, 0] == header.index("lead_hip_x")  # 踏み出し足 → 左
    assert xyz[2, R_ANKLE, 2] == 3.0
    assert np.isnan(xyz[:, 0]).all()  # 鼻はない
    assert ev == {"peak_knee_height": 0.1, "foot_contact": 0.2, "foot_plant": 0.25, "max_external_rotation": 0.3,
                  "ball_release": 0.35, "max_internal_rotation": 0.4}


def test_parse_landmark_rows_blank_event_is_none():
    header, rows = _landmark_csv({"5_1": 2}, blank_fp=True)
    _, _, ev = obp.parse_landmark_rows(header, rows)
    assert ev["foot_plant"] is None and ev["foot_contact"] is None and ev["ball_release"] == 0.35


def test_read_landmarks_from_zip(tmp_path):
    header, rows = _landmark_csv({"5_1": 3, "5_2": 2})
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(header)
    w.writerows(rows)
    path = tmp_path / "pitching_landmarks.zip"
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("landmarks.csv", buf.getvalue())
    out = obp.read_landmarks(path)
    assert sorted(out) == ["5_1", "5_2"]
    assert out["5_1"][1].shape[0] == 3 and out["5_2"][1].shape[0] == 2


# ---------- 左右反転・射影・間引き ----------
def test_mirror_left_handed_flips_only_y():
    xyz = _standing_xyz(2)
    xyz[:, R_WRIST, 1] = 0.4  # 左投手の投げ腕(左腕)は一塁側(+y)
    m = obp.mirror_left_handed(xyz, "L")
    assert m[0, R_WRIST, 1] == pytest.approx(-0.4)  # 右投手と同じ三塁側へ
    np.testing.assert_array_equal(m[..., [0, 2]], xyz[..., [0, 2]])
    np.testing.assert_array_equal(obp.mirror_left_handed(xyz, "R"), xyz)
    assert obp.mirror_left_handed(xyz, "R") is not xyz  # 写しを返す
    with pytest.raises(ValueError):
        obp.mirror_left_handed(xyz, "S")


def test_side_view_is_x_and_minus_z():
    xyz = np.array([[1.0, 5.0, 2.0]])
    np.testing.assert_array_equal(obp.side_view(xyz), [[1.0, -2.0]])
    # 正射影なので、左右反転(y の符号)で 2D は変わらない
    np.testing.assert_array_equal(obp.side_view(xyz * [1, -1, 1]), obp.side_view(xyz))


def test_decimate_360_to_120():
    t = np.round(np.arange(10) / 360, 4)  # OBP の time は小数4桁
    v = np.arange(10)
    t2, v2 = obp.decimate(t, v, 360, 120)
    assert v2.tolist() == [0, 3, 6, 9]
    assert t2.tolist() == t[::3].tolist()
    with pytest.raises(ValueError):
        obp.decimate(t, v, 360, 100)  # 整数の間引きにならない
    with pytest.raises(ValueError):
        obp.decimate(np.arange(10) / 240, v, 360, 120)  # 記録の間隔が 360Hz と合わない


def test_nearest_index():
    t = np.arange(5) / 120
    assert obp.nearest_index(t, 0.0) == 0
    assert obp.nearest_index(t, 2.4 / 120) == 2
    assert obp.nearest_index(t, 4.4 / 120) == 4  # 半コマ以内は端に寄せる
    assert obp.nearest_index(t, 5 / 120) is None  # 範囲の外
    assert obp.nearest_index(t, None) is None


def test_trunk_length_3d():
    assert obp.trunk_length_3d(_standing_xyz(3)) == pytest.approx(0.5)


# ---------- 代表球 ----------
def test_representative_closest_to_median_with_events():
    ps = [_pitch(session_pitch=f"1_{i}", speed_mph=s) for i, s in enumerate([80, 84, 82, 90])]
    assert obp.representative(ps).speed_mph == 84  # 中央値 83 に近いのは 82 と 84 → 同点なら先の 84
    no_fp = dict(ps[1].events, foot_plant=None)
    ps[1] = _pitch(session_pitch="1_1", speed_mph=84, events=no_fp)
    assert obp.representative(ps).speed_mph == 82  # 足着地のない球は選ばない(中央値は 80, 82, 90 の 82)
    assert obp.representative(ps, "foot_contact").speed_mph == 84  # 足着地に接地を使うなら選べる


def test_player_id():
    assert player_id("7") == "p_0007"
    assert player_id("1641") == "p_1641"


# ---------- 特徴量 ----------
def _pose_2d() -> np.ndarray:
    """(2, 33, 2) 正規化済み座標の合成姿勢。コマ0 = 足着地、コマ1 = リリース。"""
    xy = np.full((2, N_POINTS, 2), np.nan)
    for i in range(2):
        xy[i, L_HIP] = (0.0, 0.0)
        xy[i, R_HIP] = (0.0, 0.0)
        xy[i, L_KNEE] = (1.0, 0.0)  # 腰→膝が水平
        xy[i, L_ANKLE] = (1.0, 1.0)  # 膝→足首が真下 → 膝角度 90
        xy[i, R_ANKLE] = (-1.5, 1.0)
        xy[i, L_SHOULDER] = (0.0, -1.0)
        xy[i, R_SHOULDER] = (0.0, -1.0)  # 直立 → 前傾 0
        xy[i, R_ELBOW] = (-0.5, -1.0)  # 肩の高さ
        xy[i, R_WRIST] = (-0.5, -1.5)  # 肘で 90
    xy[1, L_ANKLE] = (2.0, 0.0)  # 膝が伸びきる → 180
    s = math.sin(math.radians(30))
    c = math.cos(math.radians(30))
    xy[1, L_SHOULDER] = xy[1, R_SHOULDER] = (s, -c)  # 投球方向へ 30 度前傾
    return xy


def test_pitching_features_known_geometry():
    xy = _pose_2d()
    t = np.array([0.5, 0.65])
    f = pitching_features(xy, t, 0, 1)
    assert list(f) == list(PITCHING_FEATURES)
    assert f["stride_length@foot_plant"] == pytest.approx(2.5)
    assert f["front_knee_angle@foot_plant"] == pytest.approx(90)
    assert f["front_knee_angle@ball_release"] == pytest.approx(180)
    assert f["front_knee_extension"] == pytest.approx(90)
    assert f["trunk_tilt@foot_plant"] == pytest.approx(0)
    assert f["trunk_tilt@ball_release"] == pytest.approx(30)
    assert f["foot_plant_to_release_ms"] == pytest.approx(150)
    assert f["elbow_angle@foot_plant"] == pytest.approx(90)
    assert f["elbow_height@foot_plant"] == pytest.approx(0)


def test_pitching_features_missing_event_gives_nan():
    f = pitching_features(_pose_2d(), np.array([0.5, 0.65]), None, 1)
    assert math.isnan(f["stride_length@foot_plant"]) and math.isnan(f["foot_plant_to_release_ms"])
    assert math.isnan(f["front_knee_extension"])
    assert f["trunk_tilt@ball_release"] == pytest.approx(30)


def test_stride_length_is_horizontal_only():
    xy = np.zeros((1, N_POINTS, 2))
    xy[0, L_ANKLE] = (1.0, 0.3)
    xy[0, R_ANKLE] = (-0.5, -0.2)
    assert stride_length(xy)[0] == pytest.approx(1.5)


# ---------- 前処理の通し ----------
def test_prepare_pitch_static_pose():
    p = _pitch()
    pp = obp.prepare_pitch(p, CONFIG)
    assert len(pp.t) == 121  # 361 コマを 3 コマごと
    assert pp.scale_m == pytest.approx(0.5)
    np.testing.assert_allclose(pp.xy_m[0, R_HIP], [-0.1, -1.0])  # 縦は −z
    np.testing.assert_allclose(pp.xy[0, R_SHOULDER], [-0.3, -1.0])  # 腰の中点が原点、体幹長 0.5 で割る
    assert pp.index["foot_plant"] == 60 and pp.index["ball_release"] == 78
    assert pp.features["stride_length@foot_plant"] == pytest.approx(0.4)
    assert pp.features["front_knee_angle@foot_plant"] == pytest.approx(180)
    assert pp.features["trunk_tilt@ball_release"] == pytest.approx(0)
    assert pp.features["foot_plant_to_release_ms"] == pytest.approx(150, abs=1)


def test_prepare_pitch_left_handed_same_2d_as_right():
    r = obp.prepare_pitch(_pitch(), CONFIG)
    xyz_l = obp.mirror_left_handed(_standing_xyz(361), "L")
    left = obp.prepare_pitch(_pitch(throws="L", xyz=xyz_l), CONFIG)
    np.testing.assert_allclose(left.xy, r.xy, equal_nan=True)


def test_prepare_pitch_one_euro_switch():
    """設定 obp.one_euro に従って One Euro をかける(静止姿勢なら結果は同じ)。"""
    cfg = copy.deepcopy(CONFIG)
    assert cfg["obp"]["one_euro"] is False
    cfg["obp"]["one_euro"] = True
    a = obp.prepare_pitch(_pitch(), cfg)
    b = obp.prepare_pitch(_pitch(), CONFIG)
    np.testing.assert_allclose(a.xy, b.xy, equal_nan=True, atol=1e-9)


# ---------- 相関 ----------
def test_pearson():
    x = np.array([1.0, 2.0, 3.0, 4.0])
    assert pearson(x, 2 * x + 1) == (pytest.approx(1.0), 4)
    assert pearson(x, -x) == (pytest.approx(-1.0), 4)
    r, n = pearson([1, 2, np.nan, 4, 5], [2, 1, 9, 4, 3])
    assert n == 4 and r == pytest.approx(np.corrcoef([1, 2, 4, 5], [2, 1, 4, 3])[0, 1])
    assert math.isnan(pearson([1, 2], [1, 2])[0])  # 3 組未満
    assert math.isnan(pearson([1, 1, 1], [1, 2, 3])[0])  # ばらつきなし


def test_fisher_ci95():
    lo, hi = fisher_ci95(0.3, 100)
    assert lo < 0.3 < hi
    assert lo == pytest.approx(0.111, abs=0.005) and hi == pytest.approx(0.468, abs=0.005)
    assert all(math.isnan(v) for v in fisher_ci95(0.3, 3))
    assert all(math.isnan(v) for v in fisher_ci95(float("nan"), 50))
