"""1球の特徴量(設計書「比較する特徴量」「特徴量の計算式」)。自分の動画と OBP の両方で同じ関数を使う。

入力は正規化した座標(両腰の中点が原点、スケールで割った値、投球方向が +x、y は下が正)と、キーフレームの添字。

特徴量の名前は「指標@キーフレーム」(設計書「データ形式」の correlations.json の例に合わせる)。
「足着地〜リリース」の区間で測る指標(前足の膝角度・肘)は、区間の代表値をどう取るかが未定(ステップ5で決める)。
それまでは候補として、足着地の時点・リリースの時点の両方を出す。
"""

from __future__ import annotations

import numpy as np

from .angles import elbow_angle, elbow_height, front_knee_angle, trunk_tilt
from .pose_io import L_ANKLE, NOSE, R_ANKLE
from .rotation3d import ROTATION_FEATURES

# 投球の特徴量の一覧: 名前 → (日本語の名前, 単位, 扱い)。扱いは設計書の表(numeric = 数値比較、reference = 参考)
PITCHING_FEATURES: dict[str, tuple[str, str, str]] = {
    "stride_length@foot_plant": ("踏み出し幅(足着地)", "体幹長比", "numeric"),
    "front_knee_angle@foot_plant": ("前足の膝角度(足着地)", "度", "numeric"),
    "front_knee_angle@ball_release": ("前足の膝角度(リリース)", "度", "numeric"),
    "front_knee_extension": ("前足の膝の伸び(リリース − 足着地)", "度", "numeric"),
    "trunk_tilt@foot_plant": ("体幹の前傾(足着地)", "度", "numeric"),
    "trunk_tilt@ball_release": ("体幹の前傾(リリース)", "度", "numeric"),
    "foot_plant_to_release_ms": ("足着地からリリースまでの時間", "ms", "numeric"),
    "elbow_angle@foot_plant": ("投げ腕の肘角度(足着地)", "度", "reference"),
    "elbow_angle@ball_release": ("投げ腕の肘角度(リリース)", "度", "reference"),
    "elbow_height@foot_plant": ("肘の高さ(足着地、肩より下が正)", "体幹長比", "reference"),
    "elbow_height@ball_release": ("肘の高さ(リリース、肩より下が正)", "体幹長比", "reference"),
    # 3D 座標での骨盤・肩の開きと捻じれ(2026-12-18 ステップ9。formlab/rotation3d.py)。正しさを確かめられないので参考
    **ROTATION_FEATURES,
}

# 打撃(素振り)の特徴量(設計書「比較する特徴量」の打撃の5つ。2026-12-17 ステップ8)。
# 体幹の傾きは投球の前傾と同じ式・同じ向き(投手方向へ倒れると正。利用者の確認)。
# 頭の移動量は OBP の打撃データに頭の点がなくお手本と比べられないので「参考」(利用者の確認)。
# 足着地〜インパクトの時間は、素振りには投球がなく OBP(マシンの球を実打)と条件が違うので「参考」(設計書)
BATTING_FEATURES: dict[str, tuple[str, str, str]] = {
    "stride_length@foot_plant": ("ステップ幅(足着地)", "体幹長比", "numeric"),
    "front_knee_angle@impact": ("前足の膝角度(インパクト)", "度", "numeric"),
    "trunk_tilt@impact": ("体幹の傾き(インパクト、投手方向が正)", "度", "numeric"),
    "head_move": ("頭の移動量(構え〜インパクト、投手方向が正)", "体幹長比", "reference"),
    "foot_plant_to_impact_ms": ("足着地からインパクトまでの時間", "ms", "reference"),
    **ROTATION_FEATURES,
}


def stride_length(xy: np.ndarray) -> np.ndarray:
    """踏み出し幅: 左右の足首(27・28)の水平距離(正規化済みなら体幹長比)。"""
    return np.abs(xy[:, L_ANKLE, 0] - xy[:, R_ANKLE, 0])


def _at(series: np.ndarray, i: int | None) -> float:
    if i is None or not 0 <= i < len(series):
        return float("nan")
    return float(series[i])


def _no_rotation() -> dict[str, float]:
    return {k: float("nan") for k in ROTATION_FEATURES}


def pitching_features(xy: np.ndarray, t: np.ndarray, foot_plant: int | None, ball_release: int | None,
                      rotation: dict[str, float] | None = None) -> dict[str, float]:
    """投球の特徴量。xy: (n, 33, 2) 正規化済み、t: (n,) 実時間(秒)、foot_plant・ball_release: 添字(なければ None)。

    rotation は 3D の特徴量(rotation3d.rotation_features。3D 座標がなければ省く → NaN)。求められない値は NaN。
    """
    knee = front_knee_angle(xy)
    tilt = trunk_tilt(xy)
    elbow = elbow_angle(xy)
    elbow_h = elbow_height(xy)
    fp, br = foot_plant, ball_release
    out = {
        "stride_length@foot_plant": _at(stride_length(xy), fp),
        "front_knee_angle@foot_plant": _at(knee, fp),
        "front_knee_angle@ball_release": _at(knee, br),
        "trunk_tilt@foot_plant": _at(tilt, fp),
        "trunk_tilt@ball_release": _at(tilt, br),
        "elbow_angle@foot_plant": _at(elbow, fp),
        "elbow_angle@ball_release": _at(elbow, br),
        "elbow_height@foot_plant": _at(elbow_h, fp),
        "elbow_height@ball_release": _at(elbow_h, br),
    }
    out["front_knee_extension"] = out["front_knee_angle@ball_release"] - out["front_knee_angle@foot_plant"]
    out["foot_plant_to_release_ms"] = (
        (float(t[br]) - float(t[fp])) * 1000 if fp is not None and br is not None else float("nan")
    )
    out.update(rotation or _no_rotation())
    return {k: out[k] for k in PITCHING_FEATURES}


def batting_features(xy: np.ndarray, t: np.ndarray, foot_plant: int | None, impact: int | None,
                     head: float = float("nan"), rotation: dict[str, float] | None = None) -> dict[str, float]:
    """打撃の特徴量。xy: (n, 33, 2) 正規化済み、t: (n,) 実時間(秒)、foot_plant・impact: 添字(なければ None)。

    head は頭の移動量(head_move で別に求める。正規化の座標は腰の中点が原点なので、ここでは測れない)。
    rotation は 3D の特徴量(投球と同じ)。求められない値は NaN。
    """
    fp, imp = foot_plant, impact
    out = {
        "stride_length@foot_plant": _at(stride_length(xy), fp),
        "front_knee_angle@impact": _at(front_knee_angle(xy), imp),
        "trunk_tilt@impact": _at(trunk_tilt(xy), imp),
        "head_move": float(head),
        "foot_plant_to_impact_ms": (float(t[imp]) - float(t[fp])) * 1000 if fp is not None and imp is not None else float("nan"),
    }
    out.update(rotation or _no_rotation())
    return {k: out[k] for k in BATTING_FEATURES}


def head_move(px: np.ndarray, scale: float, direction: int, stance: tuple[int, int], impact: int | None) -> float:
    """頭の移動量(設計書): 構えの静止時からインパクトまでの鼻(0)の水平移動 ÷ スケール。投手方向(+x)が正。

    px: (n, 33, 2) 平滑化したピクセル座標(正規化の前)。stance: 構えの区間 [i0, i1)(スケールを測った区間)。
    鼻が欠けていれば NaN。
    """
    if impact is None or not 0 <= impact < len(px):
        return float("nan")
    seg = px[stance[0] : stance[1], NOSE, 0]
    x1 = px[impact, NOSE, 0]
    if not np.isfinite(seg).any() or not np.isfinite(x1) or not scale > 0:
        return float("nan")
    return float((x1 - np.nanmedian(seg)) / scale * direction)


def pearson(x: np.ndarray, y: np.ndarray) -> tuple[float, int]:
    """ピアソンの相関係数と、使った組の数(どちらかが NaN の組は除く)。3組未満か、ばらつきがなければ r は NaN。"""
    x = np.asarray(x, dtype=float)
    y = np.asarray(y, dtype=float)
    ok = np.isfinite(x) & np.isfinite(y)
    n = int(ok.sum())
    if n < 3:
        return float("nan"), n
    xs, ys = x[ok] - x[ok].mean(), y[ok] - y[ok].mean()
    den = float(np.sqrt((xs**2).sum() * (ys**2).sum()))
    if den == 0:
        return float("nan"), n
    return float((xs * ys).sum() / den), n


def fisher_ci95(r: float, n: int) -> tuple[float, float]:
    """相関係数の 95% 信頼区間(フィッシャーの z 変換による近似)。n ≤ 3 なら (NaN, NaN)。"""
    if not np.isfinite(r) or n <= 3:
        return float("nan"), float("nan")
    z = np.arctanh(np.clip(r, -0.999999, 0.999999))
    se = 1 / np.sqrt(n - 3)
    return float(np.tanh(z - 1.96 * se)), float(np.tanh(z + 1.96 * se))
