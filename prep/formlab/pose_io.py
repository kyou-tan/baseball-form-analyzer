"""Web 画面から書き出した座標 JSON(*.pose.json)を numpy 配列に読み込む。

JSON の形は web/src/pose/poseExport.ts を参照。ここでは:
  - 範囲内のすべてのコマを連続した配列にする(取りこぼし・人なしのコマは NaN)
    間引いて推定したファイル(frame_step > 1、2段解析の1段目)は、間引いたコマだけの配列にする
  - x, y を 0〜1 からピクセルに直す(16:9 の縦横比で角度が歪まないように)。y は画像と同じ下が正
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field, replace
from pathlib import Path

import numpy as np

FORMAT = "baseball-form-analyzer/pose"
N_POINTS = 33

# 設計書「座標の向きと使う関節点」の番号
NOSE = 0
L_SHOULDER, R_SHOULDER = 11, 12
L_ELBOW, R_ELBOW = 13, 14
L_WRIST, R_WRIST = 15, 16
L_HIP, R_HIP = 23, 24
L_KNEE, R_KNEE = 25, 26
L_ANKLE, R_ANKLE = 27, 28
L_HEEL, R_HEEL = 29, 30
L_FOOT_INDEX, R_FOOT_INDEX = 31, 32  # つま先

# 左右で対になる点の番号(鼻は自分自身。web/src/analysis/points.ts の MIRROR_POINT と同じ)。
# 1〜3 左目(内・中・外)⇔ 4〜6 右目。7 以降は奇数が左・偶数が右(7・8 耳、9・10 口、11・12 肩 …)
MIRROR_POINT = np.array([0, 4, 5, 6, 1, 2, 3] + [j + 1 if j % 2 else j - 1 for j in range(7, N_POINTS)])


@dataclass
class PoseData:
    """1本の動画の推定結果。n はコマ数(範囲の先頭〜末尾、取りこぼしも含む)。"""

    frame: np.ndarray  # (n,) コマ番号(間引いたときは frame_step おき)
    t_file: np.ndarray  # (n,) ファイル上の時刻(秒)。取りこぼしは補間した値
    t_real: np.ndarray  # (n,) 実時間(秒)
    xy: np.ndarray  # (n, 33, 2) ピクセル座標。y は下が正。人なし・取りこぼしは NaN
    z: np.ndarray  # (n, 33) MediaPipe の相対的な奥行き(参考)
    vis: np.ndarray  # (n, 33) visibility。人なし・取りこぼしは 0
    world: np.ndarray  # (n, 33, 3) 3D ワールド座標(m)。人なしは NaN
    detected: np.ndarray  # (n,) bool 人を検出できたか
    width: int
    height: int
    meta: dict = field(default_factory=dict)

    @property
    def n(self) -> int:
        return len(self.frame)

    @property
    def frame_step(self) -> int:
        return int(self.meta.get("frame_step", 1))

    @property
    def fps_real(self) -> float:
        """実時間でのコマの頻度(撮影fps。読めなければファイル上のfps)。"""
        src = self.meta["source"]
        return float(src["capture_fps"] or src["file_fps"])


def parse_pose(data: dict) -> PoseData:
    if data.get("format") != FORMAT:
        raise ValueError(f"形式が違います: {data.get('format')!r}")
    if data.get("version") != 1:
        raise ValueError(f"対応していない版です: {data.get('version')!r}")
    src = data["source"]
    w, h = int(src["display_width"]), int(src["display_height"])
    scale = float(src["real_time_scale"])
    first, last = int(data["range"]["first_frame"]), int(data["range"]["last_frame"])
    step = int(data.get("frame_step", 1))  # 無い(ステップ2までのファイル)なら全コマ
    if step < 1:
        raise ValueError(f"frame_step が不正です: {step}")
    frame = np.arange(first, last + 1, step)
    n = len(frame)
    if n <= 0:
        raise ValueError("範囲にコマがありません")

    t_file = np.full(n, np.nan)
    lm = np.full((n, N_POINTS, 4), np.nan)
    world = np.full((n, N_POINTS, 4), np.nan)
    for fr in data["frames"]:
        k, rem = divmod(int(fr["i"]) - first, step)
        if rem or not 0 <= k < n:
            continue
        t_file[k] = fr["t_file"]
        if fr["lm"] is not None:
            lm[k] = np.asarray(fr["lm"], dtype=float)
        if fr["world"] is not None:
            world[k] = np.asarray(fr["world"], dtype=float)

    # 取りこぼしたコマの時刻は前後から補間する(座標は NaN のまま)
    known = ~np.isnan(t_file)
    if not known.any():
        raise ValueError("コマがありません")
    if not known.all():
        kf, kt = frame[known], t_file[known]
        filled = np.interp(frame, kf, kt)
        # 範囲の外側(先頭・末尾の取りこぼし)は、ファイル上の fps で延ばす(同じ時刻が続かないように)
        fps = float(src.get("file_fps") or 30.0)
        before, after = frame < kf[0], frame > kf[-1]
        filled[before] = kt[0] - (kf[0] - frame[before]) / fps
        filled[after] = kt[-1] + (frame[after] - kf[-1]) / fps
        t_file = filled

    detected = ~np.isnan(lm[:, 0, 0])
    xy = lm[:, :, :2] * np.array([w, h], dtype=float)
    vis = np.where(np.isnan(lm[:, :, 3]), 0.0, lm[:, :, 3])
    return PoseData(
        frame=frame,
        t_file=t_file,
        t_real=t_file * scale,
        xy=xy,
        z=lm[:, :, 2],
        vis=vis,
        world=world[:, :, :3],
        detected=detected,
        width=w,
        height=h,
        meta={k: v for k, v in data.items() if k != "frames"},
    )


def fill_frames(pose: PoseData, last_frame: int) -> PoseData:
    """間引いて推定した2段目の結果を、間のコマを直線で補って全コマの並びに直す(2026-12-19。web の fillFrames と同じ)。

    - キーフレームの検出は撮影fpsの間隔を前提にしているので、間引いたままでは渡さない(足着地が最大 37 コマずれた)
    - 両隣のどちらかが人なし・取りこぼしなら、間のコマも欠損にする
    - 範囲の長さが間引きの倍数でないとき、最後に推定したコマより後ろは欠損にする(コマ数は範囲どおりに保つ)
    全コマ推定した結果はそのまま返す。
    """
    step, m = pose.frame_step, pose.n
    if step == 1:
        return pose
    n = last_frame - int(pose.frame[0]) + 1
    i = np.arange(n)
    a, r = i // step, i % step
    b = np.minimum(a + 1, m - 1)
    over = i - (m - 1) * step  # 最後に推定したコマより後ろなら正

    def fill(v: np.ndarray, tail: float) -> np.ndarray:
        shape = (-1,) + (1,) * (v.ndim - 1)
        w, on, rest = (r / step).reshape(shape), (r == 0).reshape(shape), (over > 0).reshape(shape)
        return np.where(rest, tail, np.where(on, v[a], v[a] * (1 - w) + v[b] * w))

    src = pose.meta["source"]
    t_file = fill(pose.t_file, 0.0)
    t_file[over > 0] = pose.t_file[-1] + over[over > 0] / float(src.get("file_fps") or 30.0)
    detected = np.where(r == 0, pose.detected[a], pose.detected[a] & pose.detected[b]) & (over <= 0)
    return replace(pose, frame=pose.frame[0] + i, t_file=t_file, t_real=t_file * float(src["real_time_scale"]),
                   xy=fill(pose.xy, np.nan), z=fill(pose.z, np.nan),
                   vis=np.where(detected[:, None], fill(pose.vis, 0.0), 0.0), world=fill(pose.world, np.nan),
                   detected=detected, meta={**pose.meta, "frame_step": 1})


def load_stage2(path: str | Path, hand: str = "R") -> PoseData:
    """2段目の推定結果(1回分)を読む。間引いて推定したものは全コマの並びに直し、左は右の形にそろえる。"""
    pose = load_pose(path)
    return to_right_handed(fill_frames(pose, int(pose.meta["range"]["last_frame"])), hand)


def load_pose(path: str | Path, hand: str = "R") -> PoseData:
    """hand = "L"(左投げ・左打ち)なら右の形にそろえて返す(to_right_handed)。"""
    with open(path, encoding="utf-8") as f:
        return to_right_handed(parse_pose(json.load(f)), hand)


def to_right_handed(pose: PoseData, hand: str) -> PoseData:
    """左投げ・左打ちの推定結果を右投げ・右打ちの形にそろえる(ステップ9b。web の toRightHanded と同じ)。"R" ならそのまま。

    - 左右の点の名前を入れ替える(前足・軸足・投げ腕が右投げと同じ番号になる)
    - 2D の座標はそのまま(真横の像は、体を奥行きの向きに鏡写しにしても変わらない。投球方向の左右は正規化でそろえる)
    - 3D の world と相対的な奥行き z は、奥行きの符号を反転する(投球方向を含む鉛直面での鏡写し)
    """
    if hand == "R":
        return pose
    if hand != "L":
        raise ValueError(f"hand は R か L です: {hand!r}")
    m = MIRROR_POINT
    world = pose.world[:, m].copy()
    world[:, :, 2] *= -1
    return replace(pose, xy=pose.xy[:, m].copy(), z=-pose.z[:, m], vis=pose.vis[:, m].copy(), world=world,
                   meta={**pose.meta, "hand": "L"})
