"""Web 画面から書き出した座標 JSON(*.pose.json)を numpy 配列に読み込む。

JSON の形は web/src/pose/poseExport.ts を参照。ここでは:
  - 範囲内のすべてのコマを連続した配列にする(取りこぼし・人なしのコマは NaN)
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


@dataclass
class PoseData:
    """1本の動画の推定結果。n はコマ数(範囲の先頭〜末尾、取りこぼしも含む)。"""

    frame: np.ndarray  # (n,) コマ番号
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
    n = last - first + 1
    if n <= 0:
        raise ValueError("範囲にコマがありません")

    frame = np.arange(first, last + 1)
    t_file = np.full(n, np.nan)
    lm = np.full((n, N_POINTS, 4), np.nan)
    world = np.full((n, N_POINTS, 4), np.nan)
    for fr in data["frames"]:
        k = int(fr["i"]) - first
        if not 0 <= k < n:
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
        t_file = np.interp(frame, frame[known], t_file[known])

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
