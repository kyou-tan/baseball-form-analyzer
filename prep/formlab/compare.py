"""自分とお手本(OBP)の比較(ステップ5)。設計書「お手本の作り方と結果の優先順位」「体格の近さ」「判定の初期値」。

流れ:
  1. 体格の近さ: 身長・体重の差を OBP 全体の標準偏差で割り、二乗和の平方根を距離にする
       d = √( ((h − h0) / σh)² + ((w − w0) / σw)² )
     近い順に上位 n_mean 名(5名)を「平均」(骨格アニメーションと特徴量の平均)、上位 n_width 名(20名)を「幅」に使う
  2. お手本の値: 特徴量ごとに、5名の選手平均の平均を「お手本の平均」、20名の選手平均の標準偏差を「幅」にする
     (OBP は1人約4球あるので、先に選手ごとに平均してある = index.json の features)
  3. 自分の値: 球ごとに特徴量を出し、複数球の平均とばらつき(標準偏差)を出す
  4. 標準化した差 z = (自分の平均 − お手本の平均) ÷ 幅。|z| ≤ 1 なら「差なし」
  5. 優先順位 = |球速との相関 r| × |z|。|r| < 0.2 の指標と「参考」の指標は順位づけに使わない。
     差なしでない指標のうち上位3つを「まず見るべき点」にする
  6. 自分の球ごとのばらつきが幅の 0.5 倍を超える指標は「再現性の課題」として先に示す

動作の種類(投球・打撃)は motion(formlab/motions.py)で渡す。省くと投球。打撃のキーフレームは足着地・インパクト。

お手本の平均骨格(骨格アニメーション用):
  5名の動きを、キーフレーム(投球は足上げ最高点・足着地・リリース)の時刻を5名の平均の時刻にそろえるように
  区間ごとに伸び縮みさせて(時間正規化)、共通の時間軸(足着地 = 0 秒、120Hz)の上で点ごとに平均する。

自分の1球の時間合わせ(align_rep):
  自分のキーフレームを共通の時間軸のキーフレームに合わせ、その間を直線で伸び縮みさせる。
  区間の中を DTW で合わせる方法も計算するが、使うのは config の compare.align で選んだ方(既定は keyframe。
  DTW は検証で改善が確かめられなかったため。decisions.md 参照)。
"""

from __future__ import annotations

import json
import math
import warnings
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from .angles import angle_series
from .dtw import piecewise_time, segment_dtw
from .features import PITCHING_FEATURES
from .motions import MotionSpec, get_motion
from .rotation3d import NO_REFERENCE_DIFF, NO_REFERENCE_DIFF_NOTE
from .normalize import hip_mid
from .pose_io import N_POINTS
from .obp import POINT_NAMES

KEY_EVENTS = ("peak_knee_height", "foot_plant", "ball_release")  # 投球(既定)
NAME_TO_INDEX = {v: k for k, v in POINT_NAMES.items()}


# ---------------------------------------------------------------------------
# 1. 体格の近さ
# ---------------------------------------------------------------------------
def body_distance(h: float, w: float, h0: np.ndarray, w0: np.ndarray, sd_h: float, sd_w: float) -> np.ndarray:
    """身長 h(m)・体重 w(kg)と、選手たち (h0, w0) の距離。"""
    return np.sqrt(((np.asarray(h0) - h) / sd_h) ** 2 + ((np.asarray(w0) - w) / sd_w) ** 2)


@dataclass
class RankedPlayer:
    entry: dict  # index.json の1人分
    distance: float

    @property
    def id(self) -> str:
        return self.entry["id"]


def rank_by_body(index: list[dict], height_m: float, mass_kg: float) -> list[RankedPlayer]:
    """体格の近い順に並べる。標準偏差は OBP 全体(選手単位、不偏標準偏差)。同じ距離なら id 順。"""
    h0 = np.array([e["height_m"] for e in index], dtype=float)
    w0 = np.array([e["mass_kg"] for e in index], dtype=float)
    d = body_distance(height_m, mass_kg, h0, w0, float(np.std(h0, ddof=1)), float(np.std(w0, ddof=1)))
    order = sorted(range(len(index)), key=lambda i: (d[i], index[i]["id"]))
    return [RankedPlayer(index[i], float(d[i])) for i in order]


# ---------------------------------------------------------------------------
# 2〜6. 特徴量の比較
# ---------------------------------------------------------------------------
def _nan_stats(values: list[float], ddof: int) -> tuple[float, float, int]:
    v = np.array([np.nan if x is None else x for x in values], dtype=float)
    v = v[np.isfinite(v)]
    mean = float(v.mean()) if len(v) else math.nan
    sd = float(v.std(ddof=ddof)) if len(v) > ddof else math.nan
    return mean, sd, len(v)


@dataclass
class RefStat:
    mean: float  # 上位 n_mean 名の選手平均の平均
    sd: float  # 上位 n_width 名の選手平均の標準偏差(幅)
    n_mean: int
    n_width: int


def reference_stats(ranked: list[RankedPlayer], n_mean: int, n_width: int,
                    keys: list[str] | None = None) -> dict[str, RefStat]:
    """特徴量ごとのお手本の平均と幅。"""
    keys = keys or list(PITCHING_FEATURES)
    out = {}
    for k in keys:
        m, _, nm = _nan_stats([p.entry["features"].get(k) for p in ranked[:n_mean]], ddof=0)
        _, sd, nw = _nan_stats([p.entry["features"].get(k) for p in ranked[:n_width]], ddof=1)
        out[k] = RefStat(m, sd, nm, nw)
    return out


@dataclass
class FeatureComparison:
    key: str
    label: str
    unit: str
    mode: str  # numeric(数値比較)/ reference(参考)
    own_values: list[float]  # 球ごとの値
    own_mean: float
    own_sd: float  # 球ごとの標準偏差(2球以上)
    ref_mean: float
    ref_sd: float
    z: float  # 標準化した差
    r: float  # 球速との相関(選手平均どうし)
    no_diff: bool  # |z| ≤ no_diff_z
    rankable: bool  # 順位づけに使う(数値比較で |r| ≥ min_abs_r)
    priority: float  # |r| × |z|(順位づけに使わない指標は 0)
    repeat_issue: bool  # 球ごとのばらつきが幅の repeat_sd_ratio 倍を超える
    notes: list[str] = field(default_factory=list)


def compare_features(rep_features: list[dict[str, float]], ref: dict[str, RefStat], correlations: dict,
                     cfg: dict, motion: str | MotionSpec = "pitching") -> list[FeatureComparison]:
    """球ごとの特徴量とお手本を比べ、優先順位の高い順に並べる(同点は特徴量の定義の順)。"""
    cc = cfg["compare"]
    out = []
    spec = get_motion(motion)
    for order, (k, (label, unit, mode)) in enumerate(spec.features.items()):
        vals = [f.get(k, math.nan) for f in rep_features]
        own_mean, own_sd, n = _nan_stats(vals, ddof=1)
        rs = ref[k]
        z = (own_mean - rs.mean) / rs.sd if rs.sd and math.isfinite(rs.sd) and rs.sd > 0 else math.nan
        if k in NO_REFERENCE_DIFF:  # 3D の開き・捻じれ(ステップ9a・9b のレビュー): お手本との差は出さない
            z = math.nan
        r = (correlations.get(k) or {}).get("r")
        r = math.nan if r is None else float(r)
        rankable = mode == "numeric" and math.isfinite(r) and abs(r) >= cc["min_abs_r"] and math.isfinite(z)
        notes = []
        if n < len(vals):
            notes.append(f"{len(vals) - n}{spec.rep_counter}で測れない")
        if k in NO_REFERENCE_DIFF:
            notes.append(NO_REFERENCE_DIFF_NOTE)
        repeat = bool(math.isfinite(own_sd) and math.isfinite(rs.sd) and own_sd > cc["repeat_sd_ratio"] * rs.sd)
        out.append((order, FeatureComparison(
            key=k, label=label, unit=unit, mode=mode, own_values=vals, own_mean=own_mean, own_sd=own_sd,
            ref_mean=rs.mean, ref_sd=rs.sd, z=z, r=r,
            no_diff=bool(math.isfinite(z) and abs(z) <= cc["no_diff_z"]),
            rankable=rankable, priority=abs(r) * abs(z) if rankable else 0.0, repeat_issue=repeat, notes=notes,
        )))
    out.sort(key=lambda x: (-x[1].priority, x[0]))
    return [c for _, c in out]


def top_items(comps: list[FeatureComparison], top_n: int) -> list[FeatureComparison]:
    """「まず見るべき点」: 順位づけに使う指標のうち、差なしでないものを優先順位の高い順に top_n 個。"""
    return [c for c in comps if c.rankable and not c.no_diff][:top_n]


# ---------------------------------------------------------------------------
# お手本の動き(選手 JSON)と平均骨格
# ---------------------------------------------------------------------------
@dataclass
class PlayerMotion:
    id: str
    t: np.ndarray  # (n,) 秒(記録の先頭から)
    xy: np.ndarray  # (n, 33, 2) 正規化(両腰の中点が原点、3D の体幹長で割る。投球方向 +x、y は下が正)
    events: dict[str, float | None]  # 秒
    key_events: tuple[str, ...] = KEY_EVENTS  # 時間合わせに使うキーフレーム(打撃は足着地・インパクト)

    def key_times(self) -> list[float] | None:
        """キーフレーム(投球は足上げ最高点・足着地・リリース)の時刻。どれかがない、または順番が逆なら None。"""
        ts = [self.events.get(k) for k in self.key_events]
        if any(v is None for v in ts) or not all(a < b for a, b in zip(ts, ts[1:])):
            return None
        return [float(v) for v in ts]


def load_player(path: str | Path, motion: str | MotionSpec = "pitching") -> PlayerMotion:
    """選手 JSON(web/public/references/<動作>/<id>.json)を読み、正規化する。"""
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    frames = data["frames"]
    n = len(frames)
    xy = np.full((n, N_POINTS, 2), np.nan)
    t = np.empty(n)
    for i, fr in enumerate(frames):
        t[i] = fr["t_ms"] / 1000
        for name, (x, y) in fr["pts"].items():
            xy[i, NAME_TO_INDEX[name]] = (x, y)
    scale = float(data["trunk_length_m"])
    norm = (xy - hip_mid(xy)[:, None, :]) / scale
    events = {k: (None if v is None else v / 1000) for k, v in data["events_ms"].items()}
    # 足着地は選手 JSON の foot_plant_event のイベント(打撃は接地 foot_contact。2026-12-17 ステップ8のレビュー:
    # 以前は events_ms の foot_plant(打撃では体重 100%)をそのまま使い、特徴量の足着地と食い違っていた)
    fp_event = data.get("foot_plant_event", "foot_plant")
    if fp_event != "foot_plant":
        events["foot_plant"] = events.get(fp_event)
    return PlayerMotion(data["id"], t, norm, events, get_motion(motion).key_events)


@dataclass
class MeanMotion:
    """共通の時間軸(足着地 = 0 秒)の上のお手本の平均。"""

    t: np.ndarray  # (g,) 秒
    knots: list[float]  # キーフレーム(key_events の順)の時刻(共通の時間軸)
    xy: np.ndarray  # (g, 33, 2) 上位 n_mean 名の平均骨格
    count: np.ndarray  # (g,) 平均に入った人数(各コマ)
    curves: dict[str, np.ndarray]  # 角度の系列(上位 n_mean 名の角度の平均。DTW の相手)
    band_mean: dict[str, np.ndarray]  # 角度の系列の平均(上位 n_width 名)
    band_sd: dict[str, np.ndarray]  # 角度の系列の標準偏差(上位 n_width 名。グラフの幅)
    ids: list[str]
    key_events: tuple[str, ...] = KEY_EVENTS


def common_knots(players: list[PlayerMotion]) -> list[float]:
    """キーフレームの時刻(足着地からの差)の選手平均。共通の時間軸のキーフレームになる。"""
    rel = np.array([[t - p.key_times()[p.key_events.index("foot_plant")] for t in p.key_times()]
                    for p in players if p.key_times()])
    if len(rel) == 0:
        raise ValueError("キーフレームのそろった選手がいません")
    return [float(v) for v in rel.mean(axis=0)]


TIME_EPS = 1e-9  # 時間の比較の余裕(秒)


def resample_to_common(p: PlayerMotion, knots: list[float], grid: np.ndarray) -> np.ndarray:
    """選手の動きを共通の時間軸 grid に写す((g, 33, 2)、範囲の外は NaN)。"""
    tc = piecewise_time(p.t, p.key_times(), knots)
    out = np.full((len(grid), N_POINTS, 2), np.nan)
    # 端の一致は浮動小数の誤差で揺れる(numpy の arange と TS の作り方の違いなど)ので、1e-9 秒の余裕をとる
    inside = (grid >= tc[0] - TIME_EPS) & (grid <= tc[-1] + TIME_EPS)
    for j in range(N_POINTS):
        for d in range(2):
            v = p.xy[:, j, d]
            if np.isfinite(v).all():
                out[inside, j, d] = np.interp(grid[inside], tc, v)
    return out


def mean_motion(players_width: list[PlayerMotion], n_mean: int, cfg: dict, motion: str | MotionSpec = "pitching") -> MeanMotion:
    """players_width(体格の近い順、n_width 名)から、平均骨格と角度の幅を作る。

    共通の時間軸のキーフレームは上位 n_mean 名の平均。範囲は最初のキーフレームの timeline.before_sec 前から
    最後のキーフレームの timeline.after_sec 後まで。
    """
    cc = cfg["compare"]
    spec = get_motion(motion)
    tl = cc["timeline"][spec.name]
    usable = [p for p in players_width if p.key_times()]
    top = usable[:n_mean]
    knots = common_knots(top)
    dt = cc["grid_dt"]
    grid = np.arange(knots[0] - tl["before_sec"], knots[-1] + tl["after_sec"] + dt / 2, dt)
    each = np.stack([resample_to_common(p, knots, grid) for p in usable])  # (人, g, 33, 2)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        xy = np.nanmean(each[:n_mean], axis=0)
        count = np.isfinite(each[:n_mean, :, :, 0]).any(axis=2).sum(axis=0)
        series = [angle_series(e) for e in each]
        curves = {k: np.nanmean([s[k] for s in series[:n_mean]], axis=0) for k in series[0]}
        band_mean = {k: np.nanmean([s[k] for s in series], axis=0) for k in series[0]}
        band_sd = {k: np.nanstd([s[k] for s in series], axis=0, ddof=1) for k in series[0]}
    return MeanMotion(grid, knots, xy, count, curves, band_mean, band_sd, [p.id for p in usable], spec.key_events)


# ---------------------------------------------------------------------------
# 自分の1球とお手本の時間合わせ
# ---------------------------------------------------------------------------
@dataclass
class Alignment:
    t_keyframe: np.ndarray  # (n,) 自分の各コマの共通の時間軸での時刻(キーフレームだけで合わせた場合)
    t_dtw: np.ndarray  # (n,) キーフレーム + 区間の中を DTW で合わせた場合(区間の外はキーフレームと同じ)
    knots_own: list[int]  # 使ったキーフレームの添字(自分)
    knots_ref: list[int]  # 同じく共通の時間軸の添字
    method: str = "keyframe"  # 使う方(config の compare.align)

    @property
    def t_common(self) -> np.ndarray:
        """設定で選んだ方式での、自分の各コマの共通の時間軸での時刻。"""
        return self.t_dtw if self.method == "dtw" else self.t_keyframe


def align_rep(t: np.ndarray, xy: np.ndarray, own_index: dict[str, int | None], mean: MeanMotion,
              cfg: dict) -> Alignment:
    """自分の1球(t: 実時間 秒、xy: 正規化済み、own_index: キーフレーム名 → 添字)を共通の時間軸に合わせる。"""
    cc = cfg["compare"]
    names = [k for k in mean.key_events if own_index.get(k) is not None]
    if "foot_plant" not in names or len(names) < 2:
        raise ValueError("時間合わせには足着地ともう1つのキーフレームが必要です")
    ko = [own_index[k] for k in names]
    kr_t = [mean.knots[mean.key_events.index(k)] for k in names]
    t_kf = piecewise_time(t, [float(t[i]) for i in ko], kr_t)
    kr = [int(round((v - mean.t[0]) / cc["grid_dt"])) for v in kr_t]
    own_s = angle_series(xy)
    a = np.column_stack([own_s[k] for k in cc["dtw_series"]])
    b = np.column_stack([mean.curves[k] for k in cc["dtw_series"]])
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        scale = np.nanstd(b, axis=0)
    scale = np.where(np.isfinite(scale) & (scale > 0), scale, 1.0)
    j = segment_dtw(a, ko, b, kr, scale, cc["dtw_band"])
    t_dtw = np.where(np.isfinite(j), mean.t[0] + j * cc["grid_dt"], t_kf)
    return Alignment(t_kf, t_dtw, ko, kr, cc["align"])


def phase_differences(t_common: np.ndarray, xy: np.ndarray, mean: MeanMotion, cfg: dict,
                      motion: str | MotionSpec = "pitching") -> dict[str, dict[str, float]]:
    """区間ごと(投球は足上げ最高点→足着地、足着地→リリース)の角度の差(自分 − お手本の平均、時間合わせ後の平均)。"""
    own_s = angle_series(xy)
    out = {}
    ke = mean.key_events
    phases = {name: (mean.knots[ke.index(a)], mean.knots[ke.index(b)]) for name, a, b in get_motion(motion).phases}
    for name, (t0, t1) in phases.items():
        sel = (t_common >= t0) & (t_common <= t1)
        res = {}
        for k in cfg["compare"]["dtw_series"]:
            ref = np.interp(t_common[sel], mean.t, mean.curves[k])
            d = own_s[k][sel] - ref
            res[k] = float(np.nanmean(d)) if np.isfinite(d).any() else math.nan
        out[name] = res
    return out
