"""ステップ9b: 左投げ・左打ちを右の形にそろえる(formlab/pose_io.to_right_handed)の単体テスト。

後半は、書き出し済みの自分の動画(exports/。コミットしない)を左右反転した動画の推定結果に作り替え、
左として解析すると元と同じ結果になるかを確かめる。exports/ がない環境では飛ばす。
"""

import copy
import json
import math
from pathlib import Path

import numpy as np
import pytest

from config import CONFIG
from formlab.pose_io import (L_HIP, L_SHOULDER, L_WRIST, MIRROR_POINT, N_POINTS, NOSE, R_HIP, R_SHOULDER, R_WRIST,
                             parse_pose, to_right_handed)
from formlab.rep import analyze_rep
from formlab.segment import segment_pose

EXPORTS = Path(__file__).resolve().parents[2] / "exports"


def test_mirror_point_pairs():
    assert MIRROR_POINT[NOSE] == NOSE
    assert [MIRROR_POINT[j] for j in (1, 2, 3, 7, 9)] == [4, 5, 6, 8, 10]
    for a, b in ((L_SHOULDER, R_SHOULDER), (L_WRIST, R_WRIST), (L_HIP, R_HIP), (31, 32)):
        assert MIRROR_POINT[a] == b and MIRROR_POINT[b] == a
    assert (MIRROR_POINT[MIRROR_POINT] == np.arange(N_POINTS)).all()


def synthetic_json() -> dict:
    lm = [[j / 100, 0.5 + j / 200, j / 1000, 0.9] for j in range(N_POINTS)]
    world = [[j, -j, 10 + j, 0.9] for j in range(N_POINTS)]
    return {
        "format": "baseball-form-analyzer/pose", "version": 1,
        "source": {"display_width": 1920, "display_height": 1080, "real_time_scale": 0.25, "capture_fps": 120,
                   "file_fps": 30, "frame_count": 1},
        "range": {"first_frame": 0, "last_frame": 0}, "pose": {"model": "heavy"},
        "frames": [{"i": 0, "t_file": 0.0, "t_real": 0.0, "lm": lm, "world": world, "infer_ms": 0}],
    }


def test_to_right_handed():
    pose = parse_pose(synthetic_json())
    assert to_right_handed(pose, "R") is pose
    left = to_right_handed(pose, "L")
    m = MIRROR_POINT
    assert np.array_equal(left.xy, pose.xy[:, m])
    assert np.array_equal(left.vis, pose.vis[:, m])
    assert np.array_equal(left.world[:, :, :2], pose.world[:, m, :2])
    assert np.array_equal(left.world[:, :, 2], -pose.world[:, m, 2])
    assert np.array_equal(left.z, -pose.z[:, m])
    assert pose.world[0, L_SHOULDER, 2] == 21  # 元は変えない
    with pytest.raises(ValueError):
        to_right_handed(pose, "X")


def flip_video(data: dict) -> dict:
    """動画を左右反転したときに MediaPipe が返すはずの形(web の handedness.test.ts の flipVideo と同じ)。"""
    out = copy.copy(data)

    def flip(pts, fx):
        return None if pts is None else [[fx(pts[m][0]), *pts[m][1:]] for m in MIRROR_POINT]

    out["frames"] = [{**f, "lm": flip(f["lm"], lambda x: 1 - x), "world": flip(f["world"], lambda x: -x)}
                     for f in data["frames"]]
    return out


def load(name: str) -> dict:
    with open(EXPORTS / name, encoding="utf-8") as f:
        return json.load(f)


PITCHING = sorted(p.name for p in EXPORTS.glob("889.heavy.f*.pose.json"))
BATTING = sorted(p.name for p in EXPORTS.glob("890.heavy.f*.pose.json") if "f3924-4476" not in p.name)
STAGE1 = sorted(p.name for p in EXPORTS.glob("*.lite.s12.pose.json"))


def same_features(a: dict, b: dict, what: str):
    assert a.keys() == b.keys()
    for k, v in a.items():
        if math.isnan(v):
            assert math.isnan(b[k]), f"{what} {k}"
        else:
            assert b[k] == pytest.approx(v, abs=1e-9), f"{what} {k}"


@pytest.mark.parametrize("motion,names", [("pitching", PITCHING), ("batting", BATTING)])
def test_mirrored_video_same_as_original(motion, names):
    if not names:
        pytest.skip("exports/ に書き出した JSON がない")
    for name in names:
        data = load(name)
        a = analyze_rep(parse_pose(data), CONFIG, motion)
        b = analyze_rep(to_right_handed(parse_pose(flip_video(data)), "L"), CONFIG, motion)
        assert b.keyframes.as_dict() == a.keyframes.as_dict(), name
        assert b.direction == -a.direction
        same_features(a.features, b.features, name)


def test_mirrored_stage1_same_segments():
    if not STAGE1:
        pytest.skip("exports/ に1段目の JSON がない")
    pts = CONFIG["segment"]["points"]
    for name in STAGE1:
        data = load(name)
        a, _, _ = segment_pose(parse_pose(data), CONFIG, pts)
        b, _, _ = segment_pose(to_right_handed(parse_pose(flip_video(data)), "L"), CONFIG, pts)
        assert [(s.start_frame, s.accepted) for s in b] == [(s.start_frame, s.accepted) for s in a], name
