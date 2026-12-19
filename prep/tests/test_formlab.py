import math

import numpy as np
import pytest

from config import CONFIG
from formlab.angles import elbow_height, joint_angle, trunk_tilt
from formlab.normalize import body_scale, facing_direction, normalize, quietest_window, throw_direction, trunk_length
from formlab.pose_io import L_HIP, L_SHOULDER, R_ELBOW, R_HIP, R_SHOULDER, parse_pose
from formlab.smoothing import clean_points, interpolate_gaps, mask_low_visibility, one_euro


# ---------- 角度 ----------
def test_joint_angle_basic():
    b = np.array([[0.0, 0.0]])
    assert joint_angle(np.array([[1.0, 0.0]]), b, np.array([[0.0, 1.0]]))[0] == pytest.approx(90)
    assert joint_angle(np.array([[1.0, 0.0]]), b, np.array([[-1.0, 0.0]]))[0] == pytest.approx(180)
    assert joint_angle(np.array([[1.0, 0.0]]), b, np.array([[1.0, 1.0]]))[0] == pytest.approx(45)
    # 向き(時計回り・反時計回り)に関係なく 0〜180
    assert joint_angle(np.array([[0.0, 1.0]]), b, np.array([[1.0, 0.0]]))[0] == pytest.approx(90)


def test_joint_angle_nan():
    r = joint_angle(np.array([[np.nan, 0.0]]), np.array([[0.0, 0.0]]), np.array([[1.0, 0.0]]))
    assert np.isnan(r[0])


def body(shoulder=(0.0, -1.0), hip=(0.0, 0.0), elbow=(0.0, -1.0)):
    """1コマ分の 33 点(必要な点だけ置く)。y は下が正。"""
    xy = np.zeros((1, 33, 2))
    xy[0, L_SHOULDER] = xy[0, R_SHOULDER] = shoulder
    xy[0, L_HIP] = xy[0, R_HIP] = hip
    xy[0, R_ELBOW] = elbow
    return xy


def test_trunk_tilt_sign():
    assert trunk_tilt(body(shoulder=(0, -1)))[0] == pytest.approx(0)
    # 肩が投球方向(+x)に出ると正
    assert trunk_tilt(body(shoulder=(1, -1)))[0] == pytest.approx(45)
    assert trunk_tilt(body(shoulder=(-1, -1)))[0] == pytest.approx(-45)
    assert trunk_tilt(body(shoulder=(1, 0)))[0] == pytest.approx(90)


def test_elbow_height_sign():
    # 肘が肩より 0.2 下(y が大きい)なら +0.2
    assert elbow_height(body(shoulder=(0, -1), elbow=(0.3, -0.8)))[0] == pytest.approx(0.2)
    assert elbow_height(body(shoulder=(0, -1), elbow=(0.3, -1.1)))[0] == pytest.approx(-0.1)


# ---------- 平滑化 ----------
def test_mask_low_visibility():
    xy = np.ones((2, 2, 2))
    vis = np.array([[0.9, 0.4], [0.5, 0.0]])
    m = mask_low_visibility(xy, vis, 0.5)
    assert not np.isnan(m[0, 0]).any() and np.isnan(m[0, 1]).all()
    assert not np.isnan(m[1, 0]).any() and np.isnan(m[1, 1]).all()
    assert not np.isnan(xy).any()  # 元の配列は変えない


def test_interpolate_gaps():
    t = np.arange(10) * 0.01
    v = np.array([0, 1, np.nan, np.nan, 4, np.nan, np.nan, np.nan, np.nan, 9], dtype=float)
    out = interpolate_gaps(v, t, max_gap_sec=0.03)
    assert out[2] == pytest.approx(2) and out[3] == pytest.approx(3)
    # 4 → 9 の間は 0.05 秒 > 0.03 秒なので埋めない
    assert np.isnan(out[5:9]).all()


def test_interpolate_keeps_edges():
    t = np.arange(5) * 0.01
    out = interpolate_gaps(np.array([np.nan, 1, np.nan, 3, np.nan]), t, 1.0)
    assert np.isnan(out[0]) and np.isnan(out[4]) and out[2] == pytest.approx(2)


def test_interpolate_uses_time_not_index():
    # コマ落ちで時刻の間隔が違っても、時刻に比例して埋める
    t = np.array([0.0, 0.01, 0.04])
    out = interpolate_gaps(np.array([0.0, np.nan, 4.0]), t, 1.0)
    assert out[1] == pytest.approx(1.0)


def test_one_euro_constant_and_step():
    t = np.arange(200) / 120
    assert np.allclose(one_euro(np.full(200, 5.0), t), 5.0)
    step = np.r_[np.zeros(100), np.ones(100)]
    out = one_euro(step, t, min_cutoff=1.0, beta=0.0)
    # ローパスなので跳ばずに近づき、行き過ぎない
    assert 0 < out[100] < 0.1 and out[-1] < 1.0 and np.all(np.diff(out) >= -1e-12)


def test_one_euro_matches_first_order_lowpass_when_beta_zero():
    # beta=0 なら一定のカットオフの1次ローパス: α = 1/(1 + 1/(2π fc Δt))
    t = np.arange(3) / 100
    out = one_euro(np.array([0.0, 1.0, 1.0]), t, min_cutoff=2.0, beta=0.0)
    a = 1 / (1 + 1 / (2 * math.pi * 2.0 * 0.01))
    assert out[1] == pytest.approx(a)
    assert out[2] == pytest.approx(a + (1 - a) * a)


def test_one_euro_beta_reduces_lag():
    t = np.arange(240) / 120
    ramp = t * 1000.0  # 速い動き(1000 px/秒)
    lag0 = ramp[-1] - one_euro(ramp, t, 1.0, 0.0)[-1]
    lag1 = ramp[-1] - one_euro(ramp, t, 1.0, 0.05)[-1]
    assert lag1 < lag0 / 5


def test_one_euro_restarts_after_nan():
    t = np.arange(5) / 120
    out = one_euro(np.array([0.0, 0.0, np.nan, 10.0, 10.0]), t)
    assert np.isnan(out[2]) and out[3] == 10.0


def test_clean_points_shapes():
    rng = np.random.default_rng(0)
    xy = rng.normal(size=(50, 33, 2))
    vis = np.ones((50, 33))
    vis[10, 5] = 0.1
    t = np.arange(50) / 120
    out = clean_points(xy, vis, t, CONFIG)
    assert out.shape == xy.shape and not np.isnan(out).any()


# ---------- 正規化 ----------
def still_then_move(n=120, fps=120.0, trunk=100.0):
    """最初の半分は静止、後半は右へ動く人。体幹長は trunk px。"""
    t = np.arange(n) / fps
    xy = np.zeros((n, 33, 2))
    xs = np.where(np.arange(n) < n // 2, 500.0, 500.0 + (np.arange(n) - n // 2) * 5.0)
    xy[:, :, 0] = xs[:, None]
    xy[:, :, 1] = 600.0
    xy[:, [L_SHOULDER, R_SHOULDER], 1] = 600.0 - trunk
    return xy, t


def test_trunk_length():
    xy, _ = still_then_move(trunk=80)
    assert np.allclose(trunk_length(xy), 80)


def test_quietest_window_finds_still_part():
    xy, t = still_then_move()
    i0, i1 = quietest_window(xy, t, 0.3)
    assert i1 <= 60 and t[i1 - 1] - t[i0] >= 0.27


def test_body_scale_and_normalize():
    xy, t = still_then_move(trunk=120)
    scale, _ = body_scale(xy, t, 0.3)
    assert scale == pytest.approx(120)
    nxy = normalize(xy, scale)
    assert np.allclose((nxy[:, L_HIP] + nxy[:, R_HIP]) / 2, 0)  # 腰の中点が原点
    assert np.allclose(nxy[:, L_SHOULDER, 1], -1.0)  # 肩は 1 スケール上(y は下が正)


def test_throw_direction_ignores_walking_back():
    """前の球のあとに右から歩いて戻る途中から範囲が始まっても、向きは投球の動きで決まる(2026-12-19、動画912)。"""
    t = np.arange(0, 5, 1 / 120)
    hip_x = np.interp(t, [0, 1, 4, 5], [900, 700, 700, 800])  # 左へ歩いて戻る → 静止 → 右へ踏み込む(足着地 5秒)
    xy = np.zeros((len(t), 33, 2))
    xy[:, :, 0] = hip_x[:, None]
    end = len(t) - 1
    assert facing_direction(xy, 0, end) == -1  # 範囲の最初からだと逆になる
    assert throw_direction(xy, t, end, 1.0) == 1
    mirrored = xy.copy()
    mirrored[..., 0] = 1920 - mirrored[..., 0]
    assert throw_direction(mirrored, t, end, 1.0) == -1
    # 1秒前のあたりで腰が見えなくても、その前の見えるコマを使う
    xy[int(3.5 * 120) : int(4.5 * 120)] = np.nan
    assert throw_direction(xy, t, end, 1.0) == 1
    # 1秒より短い範囲は最初に見えるコマから。腰が見えなければ None
    assert throw_direction(xy[-30:], t[-30:], 29, 1.0) == 1
    assert throw_direction(np.full((30, 33, 2), np.nan), t[:30], 29, 1.0) is None


def test_facing_direction_and_mirror():
    xy, t = still_then_move()
    assert facing_direction(xy, 0, len(t) - 1) == 1
    flipped = xy.copy()
    flipped[..., 0] = 1920 - flipped[..., 0]
    assert facing_direction(flipped, 0, len(t) - 1) == -1
    # 反転すると、肩が +x 側に出た前傾は正のまま
    lean = body(shoulder=(-1, -1))
    assert trunk_tilt(normalize(lean, 1.0, direction=-1))[0] == pytest.approx(45)


# ---------- 読み込み ----------
def fake_export():
    lm = [[0.5, 0.5, 0.0, 0.9]] * 33
    return {
        "format": "baseball-form-analyzer/pose",
        "version": 1,
        "source": {"display_width": 1920, "display_height": 1080, "real_time_scale": 0.25, "capture_fps": 120, "file_fps": 30},
        "pose": {},
        "range": {"first_frame": 10, "last_frame": 13},
        "missing_frames": [12],
        "frames": [
            {"i": 10, "t_file": 1.0, "t_real": 0.25, "lm": lm, "world": lm, "infer_ms": 1},
            {"i": 11, "t_file": 1.1, "t_real": 0.275, "lm": None, "world": None, "infer_ms": 1},
            {"i": 13, "t_file": 1.3, "t_real": 0.325, "lm": lm, "world": lm, "infer_ms": 1},
        ],
    }


def test_parse_pose():
    p = parse_pose(fake_export())
    assert p.n == 4 and list(p.frame) == [10, 11, 12, 13]
    assert p.xy[0, 0].tolist() == [960.0, 540.0]  # ピクセルに直す
    assert list(p.detected) == [True, False, False, True]
    assert p.t_file[2] == pytest.approx(1.2)  # 取りこぼしは時刻だけ補間
    assert p.t_real[3] == pytest.approx(0.325)
    assert p.vis[1, 0] == 0 and np.isnan(p.xy[2]).all()
    assert p.fps_real == 120


def test_parse_pose_rejects_other_format():
    d = fake_export()
    d["format"] = "x"
    with pytest.raises(ValueError):
        parse_pose(d)


def test_parse_pose_with_frame_step():
    """間引いたファイル(2段解析の1段目)は、間引いたコマだけの配列にする"""
    d = fake_export()
    d["range"] = {"first_frame": 10, "last_frame": 35}
    d["frame_step"] = 12
    d["missing_frames"] = [34]
    lm = d["frames"][0]["lm"]
    d["frames"] = [
        {"i": 10, "t_file": 1.0, "t_real": 0.25, "lm": lm, "world": lm, "infer_ms": 1},
        {"i": 22, "t_file": 2.2, "t_real": 0.55, "lm": lm, "world": lm, "infer_ms": 1},
        {"i": 23, "t_file": 2.3, "t_real": 0.575, "lm": lm, "world": lm, "infer_ms": 1},  # 格子にないコマは無視
    ]
    p = parse_pose(d)
    assert list(p.frame) == [10, 22, 34] and p.frame_step == 12
    assert list(p.detected) == [True, True, False]
    assert p.t_file[2] == pytest.approx(2.2 + 12 / 30)  # 末尾の取りこぼしはファイル上の fps で延ばす
