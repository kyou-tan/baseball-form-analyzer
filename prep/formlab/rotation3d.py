"""3D 座標での骨盤と肩の回転(開き)と、その差(捻じれ)の推定(2026-12-18 ステップ9)。

設計書「比較する特徴量」の注: 骨盤と肩の回転差は真横 1 台の 2D 映像では測れないので、MediaPipe の 3D ワールド座標で
推定を試す。お手本(OBP)は関節中心の 3D 座標で同じ計算をする。

向きは OBP の座標(+X が投球方向(打撃は投手方向)、+Y はカメラから遠ざかる向き、+Z が上)にそろえる。
  - OBP 投球: +x が本塁、+y が一塁側。右投手の胸は三塁側(−y)を向くので、三塁側のカメラから見て遠い向きが +y
  - OBP 打撃: +x が投手、+y が右打席の方向。右打者の胸は −y を向く
  - MediaPipe の world: x が画像の右、y が下、z が奥(カメラから遠いほど正)。腰の中点が原点、単位は m。
    画像の向き(direction。投球方向が画像の右なら +1)を掛けて X = direction × x、Y = direction × z、Z = −y にする
    (画像を左右反転したときは、カメラの反対側から見たことになるので、奥行きの向きも反転する = 鉛直軸まわりの 180° 回転)
左右の点: 右投げ・右打ちにそろえた点(MediaPipe の番号。左 = 踏み出し足・グラブ側)を使う。

角度(度): 水平面(X, Y)に投影した線の向き。
  - 骨盤の開き = 右腰 → 左腰 の線の向き、肩の開き = 右肩 → 左肩 の線の向き
  - 0° = 線が投球方向と平行(真横を向いて閉じている)、正 = 胸が投球方向へ回って開いた向き
  - 捻じれ = 骨盤の開き − 肩の開き(骨盤が肩より先に開いていると正)
カメラが鉛直軸まわりに少しずれると、骨盤・肩の開きは同じ角度だけずれるが、捻じれは差なので打ち消し合う(理屈の上で)。

注意(2026-12-18 ステップ9の確認):
  - OBP の POI の捻じれ(rotation_hip_shoulder_separation_fp)は胸郭全体の向きを使うので、関節中心の線で計算した値と
    約 23° ずれる(相関 r = 0.74)。肩の線は肩甲骨の動きが入るため。アプリとお手本は同じ定義(関節中心・肩の点の線)で比べる
  - MediaPipe の奥行きは 1 台のカメラからの推測で、正しさは未確認。指標は「参考」にする
"""

from __future__ import annotations

import numpy as np

from .pose_io import L_HIP, L_SHOULDER, R_HIP, R_SHOULDER
from .smoothing import interpolate_gaps, smooth_series

# 特徴量の名前(features.py の PITCHING_FEATURES / BATTING_FEATURES に足す)
ROTATION_FEATURES: dict[str, tuple[str, str, str]] = {
    "pelvis_rotation@foot_plant": ("骨盤の開き(足着地、3D 推定)", "度", "reference"),
    "shoulder_rotation@foot_plant": ("肩の開き(足着地、3D 推定)", "度", "reference"),
    "hip_shoulder_separation@foot_plant": ("骨盤と肩の捻じれ(足着地、3D 推定)", "度", "reference"),
}
# お手本との差(z・差あり/差なし)を出さない指標(ステップ9a・9b のレビュー、利用者の判断)。自分の値どうしの比較に使う。
# 3つ共通の理由(2026-12-19): MediaPipe の奥行きの推定に一定の向きの偏りがあり、889 を左右反転して解析すると、本来は同じになるはずの
# 捻じれが約 50° 変わって符号も逆になった。お手本との差(自分の投球で約 −24°)は、この偏りで説明できる大きさ。
# 開きだけの理由(2026-12-18): OBP の投球では、足着地の前後 ±33ms で骨盤の開きが約 42°・肩の開きが約 50° 変わる(捻じれは約 8°)。アプリの足着地の検出と
# OBP のイベントの差は 10〜90% で −53〜+11ms あるので、お手本との差が時刻のずれで決まってしまう
NO_REFERENCE_DIFF: frozenset[str] = frozenset(ROTATION_FEATURES)
NO_REFERENCE_DIFF_NOTE = "お手本との差は出さない(3D の奥行きの推定に偏りがある)"
# 使う点(右投げ・右打ちにそろえた MediaPipe の番号)
ROTATION_POINTS = (L_SHOULDER, R_SHOULDER, L_HIP, R_HIP)


def mediapipe_to_obp(world: np.ndarray, direction: int) -> np.ndarray:
    """MediaPipe の world (…, 3)(x 右・y 下・z 奥)→ OBP の向き (X 投球方向・Y 奥・Z 上)。"""
    if direction not in (1, -1):
        raise ValueError(f"direction は 1 か -1: {direction}")
    return np.stack([direction * world[..., 0], direction * world[..., 2], -world[..., 1]], axis=-1)


def clean_world(world: np.ndarray, vis: np.ndarray, t: np.ndarray, cfg: dict,
                points: tuple[int, ...] = ROTATION_POINTS, smooth: bool = True) -> np.ndarray:
    """2D の点と同じ下ごしらえ(visibility の低い点を欠損 → 短い欠損の線形補間 →(smooth なら)平滑化)を
    world の x・y・z にかける。

    world: (n, 33, 3)、vis: (n, 33)、t: (n,) 実時間(秒)。points 以外の点は NaN にする(計算を省くため)。
    """
    out = np.full_like(world, np.nan, dtype=float)
    for j in points:
        for d in range(3):
            v = np.where(vis[:, j] < cfg["visibility_min"], np.nan, world[:, j, d])
            v = interpolate_gaps(v, t, cfg["interp_max_gap_sec"])
            out[:, j, d] = smooth_series(v, t, cfg) if smooth else v
    return out


def wrap_deg(a: np.ndarray | float) -> np.ndarray | float:
    """角度を (−180, 180] に収める。"""
    return 180 - (180 - np.asarray(a, dtype=float)) % 360


def line_angle(xyz: np.ndarray, a: int, b: int) -> np.ndarray:
    """(n, 33, 3) の点 a → b の線を水平面(X, Y)に投影した向き(度、+X が 0°、+Y へ回ると正)。"""
    d = xyz[:, b] - xyz[:, a]
    return np.degrees(np.arctan2(d[:, 1], d[:, 0]))


def rotation_series(xyz: np.ndarray) -> dict[str, np.ndarray]:
    """OBP の向きの 3D 座標 (n, 33, 3) → 骨盤の開き・肩の開き・捻じれの系列(度)。"""
    pelvis = line_angle(xyz, R_HIP, L_HIP)
    shoulder = line_angle(xyz, R_SHOULDER, L_SHOULDER)
    return {"pelvis": pelvis, "shoulder": shoulder, "separation": wrap_deg(pelvis - shoulder)}


def _at(series: np.ndarray, i: int | None) -> float:
    if i is None or not 0 <= i < len(series):
        return float("nan")
    return float(series[i])


def rotation_features(xyz: np.ndarray, foot_plant: int | None) -> dict[str, float]:
    """3D の特徴量(ROTATION_FEATURES の順)。xyz: OBP の向きの (n, 33, 3)。求められない値は NaN。"""
    s = rotation_series(xyz)
    return {
        "pelvis_rotation@foot_plant": _at(s["pelvis"], foot_plant),
        "shoulder_rotation@foot_plant": _at(s["shoulder"], foot_plant),
        "hip_shoulder_separation@foot_plant": _at(s["separation"], foot_plant),
    }
