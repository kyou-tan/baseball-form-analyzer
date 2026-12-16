"""動作の種類(投球・打撃)ごとの定義。設計書「動作フェーズ」「比較する特徴量」(2026-12-17 ステップ8)。

Web 側の正本は web/src/motions/<動作>.json(名前・単位・扱い)。ここはそれと同じ内容を Python で持つ。
キーフレームの名前は OBP・お手本データのイベント名にそろえる(投球: peak_knee_height・foot_plant・ball_release、
打撃: foot_plant・impact。打撃の foot_plant は OBP の接地(fp_10)、impact はアプリと同じ検出ルールを OBP に当てた時刻。
選手 JSON の foot_plant_event・impact_event を参照)。
"""

from __future__ import annotations

from dataclasses import dataclass

from .features import BATTING_FEATURES, PITCHING_FEATURES


@dataclass(frozen=True)
class MotionSpec:
    name: str  # "pitching" / "batting"
    label: str
    features: dict[str, tuple[str, str, str]]  # 名前 → (日本語の名前, 単位, 扱い)
    # 共通の時間軸のキーフレーム(時間合わせ・お手本の平均骨格に使う順。足着地を必ず含む)
    key_events: tuple[str, ...]
    # 自分の動画のキーフレーム(formlab/keyframes.py の Keyframes の属性)→ イベント名
    keyframe_to_event: dict[str, str]
    # 区間ごとの角度の差を出す区間: (名前, 始まりのイベント, 終わりのイベント)
    phases: tuple[tuple[str, str, str], ...]
    # 速さの指標の名前(球速との相関・お手本の一覧の列)
    speed_label: str
    # 数を数えるときの助数詞(3 球 / 3 回)
    rep_counter: str


PITCHING = MotionSpec(
    name="pitching",
    label="投球",
    features=PITCHING_FEATURES,
    key_events=("peak_knee_height", "foot_plant", "ball_release"),
    keyframe_to_event={"peak_knee": "peak_knee_height", "foot_plant": "foot_plant", "release": "ball_release"},
    phases=(("踏み出し(足上げ最高点→足着地)", "peak_knee_height", "foot_plant"),
            ("加速(足着地→リリース)", "foot_plant", "ball_release")),
    speed_label="球速",
    rep_counter="球",
)

# 打撃のフェーズ(設計書: 構え → テイクバック → 足着地 → インパクト → フォロー)のうち、検出できるキーフレームは
# 足着地とインパクトだけ(足上げ最高点は打撃では使わない。decisions.md 2026-12-16)。区間は「足着地→インパクト」だけ
BATTING = MotionSpec(
    name="batting",
    label="打撃(素振り)",
    features=BATTING_FEATURES,
    key_events=("foot_plant", "impact"),
    keyframe_to_event={"foot_plant": "foot_plant", "impact": "impact"},
    phases=(("スイング(足着地→インパクト)", "foot_plant", "impact"),),
    speed_label="バットスピード",
    rep_counter="回",
)

MOTIONS: dict[str, MotionSpec] = {"pitching": PITCHING, "batting": BATTING}


def get_motion(name: str | MotionSpec) -> MotionSpec:
    if isinstance(name, MotionSpec):
        return name
    try:
        return MOTIONS[name]
    except KeyError:
        raise ValueError(f"動作の種類が不明です: {name!r}") from None
