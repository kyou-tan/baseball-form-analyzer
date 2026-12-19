"""間引いて推定した2段目を、全コマの並びに直す処理(formlab/pose_io.fill_frames)の単体テスト(2026-12-19)。"""

import numpy as np

from formlab.pose_io import N_POINTS, fill_frames, parse_pose


def thinned(first: int, last: int, step: int, none: tuple = (), drop: tuple = ()) -> dict:
    """first から step おきに推定した結果。点の座標はコマ番号に比例する。none のコマは人なし、drop のコマは取りこぼし。"""
    frames = []
    for i in range(first, last + 1, step):
        if i in drop:
            continue
        lm = None if i in none else [[i / 1000, j / 100, 0.0, 0.5 + i / 1000] for j in range(N_POINTS)]
        world = None if i in none else [[i, j, -i, 0.9] for j in range(N_POINTS)]
        frames.append({"i": i, "t_file": i / 30, "t_real": i / 120, "lm": lm, "world": world, "infer_ms": 0})
    return {"format": "baseball-form-analyzer/pose", "version": 1,
            "source": {"display_width": 1000, "display_height": 100, "real_time_scale": 0.25, "capture_fps": 120,
                       "file_fps": 30, "frame_count": 1000},
            "range": {"first_frame": first, "last_frame": last}, "frame_step": step, "pose": {"model": "heavy"},
            "frames": frames}


def test_fill_between():
    p = fill_frames(parse_pose(thinned(10, 14, 2)), 14)
    assert p.frame.tolist() == [10, 11, 12, 13, 14] and p.frame_step == 1
    np.testing.assert_allclose(p.t_real, p.frame / 120)
    np.testing.assert_allclose(p.xy[:, 3, 0], p.frame)
    np.testing.assert_allclose(p.vis[:, 3], 0.5 + p.frame / 1000)
    np.testing.assert_allclose(p.world[:, 3, 2], -p.frame)
    assert p.detected.all()


def test_full_frames_unchanged():
    p = parse_pose(thinned(10, 14, 1))
    assert fill_frames(p, 14) is p


def test_missing_neighbor_stays_missing():
    for kw in ({"none": (12,)}, {"drop": (12,)}):
        p = fill_frames(parse_pose(thinned(10, 16, 2, **kw)), 16)
        ok = [True, False, False, False, True, True, True]
        assert p.detected.tolist() == ok
        assert np.isfinite(p.xy[:, 0, 0]).tolist() == ok
        assert (p.vis[:, 0] > 0).tolist() == ok
        np.testing.assert_allclose(p.t_real, p.frame / 120)


def test_range_not_multiple_of_step():
    p = fill_frames(parse_pose(thinned(10, 15, 2)), 15)
    assert p.frame.tolist() == [10, 11, 12, 13, 14, 15]
    assert p.xy[4, 0, 0] == 14 and np.isnan(p.xy[5, 0, 0]) and not p.detected[5]
    np.testing.assert_allclose(p.t_real, p.frame / 120)
