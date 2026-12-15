"""角度・比率の特徴量(設計書「特徴量の計算式」)。入力は正規化した座標(投球方向が +x、y は下が正)。"""

from __future__ import annotations

import numpy as np

from .normalize import hip_mid, shoulder_mid
from .pose_io import L_ANKLE, L_HIP, L_KNEE, R_ELBOW, R_SHOULDER, R_WRIST


def joint_angle(a: np.ndarray, b: np.ndarray, c: np.ndarray) -> np.ndarray:
    """点 b でなす角 ∠abc(度、0〜180)。伸びきりが 180。a, b, c: (n, 2)。どれかが NaN なら NaN。"""
    u = a - b
    v = c - b
    dot = np.sum(u * v, axis=-1)
    cross = u[..., 0] * v[..., 1] - u[..., 1] * v[..., 0]
    # atan2 で求めると、acos より 0 度・180 度付近の誤差が小さい
    return np.degrees(np.abs(np.arctan2(cross, dot)))


def trunk_tilt(xy: np.ndarray) -> np.ndarray:
    """体幹の前傾(度)。両腰の中点→両肩の中点のベクトルと鉛直上向きのなす角。投球方向(+x)へ倒れると正。

    y は下が正なので、鉛直上向きは (0, -1)。直立で 0、投球方向へ 90 度倒れると +90。
    """
    d = shoulder_mid(xy) - hip_mid(xy)
    return np.degrees(np.arctan2(d[:, 0], -d[:, 1]))


def front_knee_angle(xy: np.ndarray) -> np.ndarray:
    """前足(右投手は左足)の膝角度: 左腰(23)・左膝(25)・左足首(27)。"""
    return joint_angle(xy[:, L_HIP], xy[:, L_KNEE], xy[:, L_ANKLE])


def elbow_angle(xy: np.ndarray) -> np.ndarray:
    """投げ腕(右腕)の肘角度(参考): 右肩(12)・右肘(14)・右手首(16)。"""
    return joint_angle(xy[:, R_SHOULDER], xy[:, R_ELBOW], xy[:, R_WRIST])


def elbow_height(xy: np.ndarray) -> np.ndarray:
    """肘の高さ(参考): (両肩の中点の高さ − 右肘の高さ)。正規化済み座標ならスケール比。

    y は下が正なので、高さ = −y。肘が肩より下なら正。
    """
    return xy[:, R_ELBOW, 1] - shoulder_mid(xy)[:, 1]


def angle_series(xy: np.ndarray) -> dict[str, np.ndarray]:
    """ステップ2で描くグラフの系列をまとめて計算する。"""
    return {
        "front_knee_angle": front_knee_angle(xy),
        "trunk_tilt": trunk_tilt(xy),
        "elbow_angle": elbow_angle(xy),
        "elbow_height": elbow_height(xy),
    }
