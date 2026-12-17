"""自分の動画の1球(2段目の範囲の JSON 1つ)を、キーフレーム検出 → 平滑化 → 正規化 → 特徴量まで通す(ステップ5)。

detect_events.py stage2 と同じ範囲で基準(手首の速さ最大)を探し、正規化は設計書どおり
(スケール = 範囲の始め〜足着地で最も静かな区間の体幹長、向き = 構え → 足着地の腰の移動)にする。
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from .features import batting_features, head_move, pitching_features
from .keyframes import Keyframes, detect_keyframes
from .motions import get_motion
from .plots import analyze
from .pose_io import PoseData
from .rotation3d import clean_world, mediapipe_to_obp, rotation_features


def stage2_search(pose: PoseData, cfg: dict) -> tuple[int, int]:
    """2段目の範囲から、前後に足した余白を除いた「基準を探す範囲」(添字 [lo, hi))。1段目の間引きの分だけ広げる。"""
    sc = cfg["segment"]
    fps = pose.fps_real
    step1 = sc["stage1_frame_step"]
    lo = max(0, int(round(sc["stage2_before_sec"] * fps)) - step1)
    hi = min(pose.n, pose.n - int(round(sc["stage2_after_sec"] * fps)) + step1)
    return lo, hi


@dataclass
class RepAnalysis:
    """1球の解析結果。添字は pose の添字(コマ番号ではない)。"""

    pose: PoseData
    keyframes: Keyframes
    t: np.ndarray  # (n,) 実時間(秒)
    xy: np.ndarray  # (n, 33, 2) 平滑化 → 正規化(両腰の中点が原点、スケールで割る、投球方向 +x、y は下が正)
    scale: float  # px
    direction: int
    index: dict[str, int | None]  # キーフレーム名(OBP の events_ms と同じ名前)→ 添字
    features: dict[str, float] = field(default_factory=dict)
    notes: list[str] = field(default_factory=list)


# 自分の動画のキーフレーム名(keyframes.py)→ OBP・お手本データのイベント名(投球。打撃は motions.BATTING)
KEYFRAME_TO_EVENT = {"peak_knee": "peak_knee_height", "foot_plant": "foot_plant", "release": "ball_release"}


def analyze_rep(pose: PoseData, cfg: dict, motion: str = "pitching") -> RepAnalysis:
    """1球(打撃は1スイング)を解析する。motion: "pitching" / "batting"。"""
    spec = get_motion(motion)
    kf = detect_keyframes(pose, spec.name, cfg, stage2_search(pose, cfg))
    notes = list(kf.notes)
    if kf.foot_plant is None:
        raise ValueError(f"足着地が見つからないので正規化できません({'、'.join(notes)})")
    a = analyze(pose, cfg, plant_frame=kf.foot_plant)
    frame = pose.frame
    index = {}
    for k, ev in spec.keyframe_to_event.items():
        f = getattr(kf, k)
        index[ev] = None if f is None else int(np.searchsorted(frame, f))
    # 3D の骨盤・肩の開きと捻じれ(ステップ9): MediaPipe の world を 2D と同じく下ごしらえして OBP の向きに直す
    rot = rotation_features(mediapipe_to_obp(clean_world(pose.world, pose.vis, a.t, cfg), a.direction), index["foot_plant"])
    if spec.name == "pitching":
        feats = pitching_features(a.smooth, a.t, index["foot_plant"], index["ball_release"], rot)
    else:
        head = head_move(a.smooth_px, a.scale, a.direction, a.scale_window, index["impact"])
        feats = batting_features(a.smooth, a.t, index["foot_plant"], index["impact"], head, rot)
    return RepAnalysis(pose, kf, a.t, a.smooth, a.scale, a.direction, index, feats, notes)
