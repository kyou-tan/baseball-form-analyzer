"""Web 画面から書き出した座標 JSON(*.pose.json)を numpy 配列に読み込む。

JSON の形は web/src/pose/poseExport.ts を参照。ここでは:
  - 範囲内のすべてのコマを連続した配列にする(取りこぼし・人なしのコマは NaN)
    間引いて推定したファイル(frame_step > 1、2段解析の1段目)は、間引いたコマだけの配列にする
  - x, y を 0〜1 からピクセルに直す(16:9 の縦横比で角度が歪まないように)。y は画像と同じ下が正
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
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


def load_pose(path: str | Path) -> PoseData:
    with open(path, encoding="utf-8") as f:
        return parse_pose(json.load(f))
