"""お手本データ: OpenBiomechanics Project(OBP)の投球・打撃データの読み込みと前処理(ステップ4、打撃はステップ8)。

元データ(prep/data/raw/obp/。コミットしない。ライセンス CC BY-NC-SA 4.0):
  pitching_landmarks.zip  関節中心の 3D 座標(m、360Hz)。GitHub Releases の dataset-v1
  metadata.csv            選手(user)・身長(m)・体重(kg)・年齢・競技レベル・球速(mph)
  poi_metrics.csv         1球ごとの要約指標(投げ腕の左右 p_throws や OBP が計算した 3D の指標)

OBP の座標(公式 README「Global Coordinate System」): +x が二塁→本塁(投球方向)、+y が一塁方向、+z が上。
三塁側から見た面(設計書: 投球方向が右)は、x をそのまま右、z を上にした正射影になる。アプリの画像座標に
合わせて縦は「下が正」にする: 2D = (x, −z)。

左右の扱い: OBP の点の名前は投げ腕側(shoulder_jc, rear_hip …)とグラブ側(glove_shoulder_jc, lead_hip …)で
付いている。投げ腕側を MediaPipe の「右」の番号に当てれば、左投手も右投手と同じ並びになる(左右反転)。
3D でも鏡に映した形にするため、左投手は y の符号を反転する(正射影の 2D は y を使わないので変わらない)。

打撃(prep/data/raw/obp/hitting/。2026-12-17 ステップ8):
  hitting_landmarks.zip  関節中心の 3D 座標(m、360Hz)。頭(鼻)・かかと・つま先はない
  metadata.csv           選手・身長(インチ)・体重(ポンド)・打席(hitter_side)・バットスピード(mph)など
  poi_metrics.csv        1スイングごとの要約指標
座標の向き(公式 README): +x が本塁→投手、+y が右打席の方向、+z が上。打者の胸側から見た面(設計書: 投手方向が右)も
投球と同じ (x, −z) の正射影になる(右打者の胸は −y を向くので、−y 側から +y を見ると +x が右)。
打撃の点の名前は解剖学的な左右(lsjc, right_hip …)なので、右打者はそのまま、左打者は左右の名前を入れ替えて
(前 = 投手側の足が MediaPipe の左になる)y の符号を反転する。
打撃のインパクト(2026-12-17 ステップ8のレビュー): OBP のコンタクト(contact_time)はそのまま "contact" に置き、
お手本の "impact" は、アプリと同じ検出ルール(肩の見かけの幅。rule_impact)を OBP の座標に当てて決める
(cfg["obp"]["impact_event_batting"])。自分の動画の検出はコンタクトより約 25ms 早く出るので、お手本だけコンタクトを
使うと、インパクトの時点の角度に系統的な差が出るため。
"""

from __future__ import annotations

import csv
import io
import zipfile
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from .pose_io import (L_ANKLE, L_ELBOW, L_HIP, L_KNEE, L_SHOULDER, L_WRIST, N_POINTS, R_ANKLE, R_ELBOW, R_HIP, R_KNEE,
                      R_SHOULDER, R_WRIST)

# OBP の関節中心 → MediaPipe の番号(投げ腕側 = 右、グラブ側・踏み出し足 = 左)。
# OBP に頭(鼻)・かかと・つま先の関節中心はない。手の中心(hand_jc)は MediaPipe に当たる点がないので使わない。
# 注意: MediaPipe の「腰」は皮膚の上から見た位置で、OBP の股関節中心(骨盤の中)とはずれる(設計書。ずれの量は未検証)
LANDMARK_TO_MP: dict[str, int] = {
    "glove_shoulder_jc": L_SHOULDER,
    "shoulder_jc": R_SHOULDER,
    "glove_elbow_jc": L_ELBOW,
    "elbow_jc": R_ELBOW,
    "glove_wrist_jc": L_WRIST,
    "wrist_jc": R_WRIST,
    "lead_hip": L_HIP,
    "rear_hip": R_HIP,
    "lead_knee_jc": L_KNEE,
    "rear_knee_jc": R_KNEE,
    "lead_ankle_jc": L_ANKLE,
    "rear_ankle_jc": R_ANKLE,
}
# 選手 JSON の点の名前(設計書「データ形式」の l_shoulder などに合わせる)
POINT_NAMES: dict[int, str] = {
    L_SHOULDER: "l_shoulder", R_SHOULDER: "r_shoulder",
    L_ELBOW: "l_elbow", R_ELBOW: "r_elbow",
    L_WRIST: "l_wrist", R_WRIST: "r_wrist",
    L_HIP: "l_hip", R_HIP: "r_hip",
    L_KNEE: "l_knee", R_KNEE: "r_knee",
    L_ANKLE: "l_ankle", R_ANKLE: "r_ankle",
}
# OBP のイベントの列 → 選手 JSON の名前。時刻は記録の先頭からの秒
EVENT_COLUMNS: dict[str, str] = {
    "peak_knee_height": "pkh_time",
    "foot_contact": "fp_10_time",  # 踏み出し足に体重の 10% がかかった瞬間(接地)
    "foot_plant": "fp_100_time",  # 体重の 100%(OBP の foot plant)
    "max_external_rotation": "MER_time",
    "ball_release": "BR_time",
    "max_internal_rotation": "MIR_time",
}


@dataclass
class ObpPitch:
    """OBP の1球。座標は投げ腕側を右に揃えたもの(左投手は鏡に映した形)。"""

    session_pitch: str
    user: str
    throws: str  # 元の投げ腕 "R" / "L"
    speed_mph: float
    height_m: float
    mass_kg: float
    age_yrs: float | None
    level: str
    t: np.ndarray  # (n,) 秒。記録の先頭が 0
    xyz: np.ndarray  # (n, 33, 3) m。対応のない点は NaN
    events: dict[str, float | None] = field(default_factory=dict)  # EVENT_COLUMNS の名前 → 秒(なければ None)
    poi: dict[str, str] = field(default_factory=dict)  # poi_metrics.csv の行(照合用)

    @property
    def mirrored(self) -> bool:
        return self.throws == "L"


def _float_or_none(s: str | None) -> float | None:
    if s is None or s.strip() == "":
        return None
    return float(s)


def parse_landmark_rows(header: list[str], rows: list[list[str]], mapping: dict[str, int] | None = None,
                        event_columns: dict[str, str] | None = None) -> tuple[np.ndarray, np.ndarray, dict[str, float | None]]:
    """landmarks.csv の1球分の行 → (t, xyz (n, 33, 3), イベントの秒)。イベントは全行で同じ値が入っている。

    mapping(OBP の点 → MediaPipe の番号)と event_columns の既定は投球のもの。
    """
    mapping = LANDMARK_TO_MP if mapping is None else mapping
    event_columns = EVENT_COLUMNS if event_columns is None else event_columns
    ix = {k: i for i, k in enumerate(header)}
    n = len(rows)
    t = np.array([float(r[ix["time"]]) for r in rows])
    xyz = np.full((n, N_POINTS, 3), np.nan)
    for name, j in mapping.items():
        for d, axis in enumerate("xyz"):
            col = ix[f"{name}_{axis}"]
            xyz[:, j, d] = [float(r[col]) if r[col] != "" else np.nan for r in rows]
    events = {key: _float_or_none(rows[0][ix[col]]) for key, col in event_columns.items()}
    return t, xyz, events


def read_landmarks(zip_path: str | Path) -> dict[str, tuple[np.ndarray, np.ndarray, dict[str, float | None]]]:
    """pitching_landmarks.zip の landmarks.csv を展開せずに読み、session_pitch ごとにまとめる。"""
    header, grouped = read_landmark_groups(zip_path)
    return {k: parse_landmark_rows(header, rows) for k, rows in grouped.items()}


def read_landmark_groups(zip_path: str | Path) -> tuple[list[str], dict[str, list[list[str]]]]:
    """landmarks.csv を展開せずに読み、(見出し, 1列目(session_pitch / session_swing)ごとの行) を返す。"""
    grouped: dict[str, list[list[str]]] = {}
    with zipfile.ZipFile(zip_path) as z:
        names = [n for n in z.namelist() if n.endswith(".csv")]
        if len(names) != 1:
            raise ValueError(f"zip の中の CSV が1つではありません: {names}")
        with z.open(names[0]) as raw:
            reader = csv.reader(io.TextIOWrapper(raw, encoding="utf-8"))
            header = next(reader)
            for row in reader:
                grouped.setdefault(row[0], []).append(row)
    return header, grouped


def read_csv_by_pitch(path: str | Path, key: str = "session_pitch") -> dict[str, dict[str, str]]:
    with open(path, encoding="utf-8", newline="") as f:
        return {row[key]: row for row in csv.DictReader(f)}


def mirror_left_handed(xyz: np.ndarray, throws: str) -> np.ndarray:
    """左投手なら y(一塁方向)の符号を反転した写しを返す。右投手はそのまま(写し)。"""
    out = xyz.copy()
    if throws == "L":
        out[..., 1] *= -1
    elif throws != "R":
        raise ValueError(f"投げ腕が不明です: {throws!r}")
    return out


def load_pitches(raw_dir: str | Path) -> list[ObpPitch]:
    """prep/data/raw/obp/ の3つのファイルから全球を読む(session_pitch の順)。"""
    raw_dir = Path(raw_dir)
    lm = read_landmarks(raw_dir / "pitching_landmarks.zip")
    meta = read_csv_by_pitch(raw_dir / "metadata.csv")
    poi = read_csv_by_pitch(raw_dir / "poi_metrics.csv")
    missing = sorted(set(lm) - set(meta)) + sorted(set(lm) - set(poi))
    if missing:
        raise ValueError(f"metadata.csv / poi_metrics.csv にない球があります: {missing[:5]}")
    pitches = []
    for key in sorted(lm, key=_pitch_sort_key):
        t, xyz, events = lm[key]
        events = drop_inconsistent_events(events)
        m, p = meta[key], poi[key]
        throws = p["p_throws"]
        pitches.append(ObpPitch(
            session_pitch=key,
            user=m["user"],
            throws=throws,
            speed_mph=float(m["pitch_speed_mph"]),
            height_m=float(m["session_height_m"]),
            mass_kg=float(m["session_mass_kg"]),
            age_yrs=_float_or_none(m.get("age_yrs")),
            level=m["playing_level"],
            t=t,
            xyz=mirror_left_handed(xyz, throws),
            events=events,
            poi=p,
        ))
    return pitches


def drop_inconsistent_events(events: dict[str, float | None]) -> dict[str, float | None]:
    """リリースより後に記録された接地・足着地を、イベントなし(None)にする。

    2026-12-16 ステップ5: 1球(2918_3)で接地(fp_10)・足着地(fp_100)がリリースの後に記録されていた
    (同じ選手のほかの球はリリースの 0.2〜0.6 秒前)。フォースプレートのイベントの誤りとみなし、
    足着地のイベントがない球と同じく、特徴量の選手平均と代表球から外す。
    """
    out = dict(events)
    br = out.get("ball_release")
    if br is not None:
        for k in ("foot_contact", "foot_plant"):
            if out.get(k) is not None and out[k] >= br:
                out[k] = None
    return out


def _pitch_sort_key(session_pitch: str) -> tuple[int, int]:
    s, p = session_pitch.split("_")
    return int(s), int(p)


def side_view(xyz: np.ndarray) -> np.ndarray:
    """(…, 3) → (…, 2): 三塁側から見た正射影。横 = x(投球方向が右)、縦 = −z(下が正)。単位は m のまま。"""
    return np.stack([xyz[..., 0], -xyz[..., 2]], axis=-1)


def decimate(t: np.ndarray, values: np.ndarray, src_hz: float, dst_hz: float) -> tuple[np.ndarray, np.ndarray]:
    """src_hz の記録を dst_hz に間引く(先頭から step コマごと)。src_hz が dst_hz の整数倍でなければ ValueError。

    OBP のデータは 20Hz のローパスフィルタ済み(公式 README)なので、間引く前のフィルタはかけない。
    記録の間隔が src_hz と合っているかも確かめる(OBP の time は小数4桁に丸められているので 1% まで許す)。
    """
    ratio = src_hz / dst_hz
    step = int(round(ratio))
    if step < 1 or abs(ratio - step) > 1e-9:
        raise ValueError(f"{src_hz}Hz → {dst_hz}Hz は整数の間引きになりません")
    if len(t) >= 2:
        dt = float(np.median(np.diff(t)))
        if abs(dt * src_hz - 1) > 0.01:
            raise ValueError(f"記録の間隔 {dt:.5f} 秒が {src_hz}Hz と合いません")
    return t[::step], values[::step]


def nearest_index(t: np.ndarray, sec: float | None) -> int | None:
    """時刻 sec に最も近いコマの添字。sec が None か、記録の範囲の外(半コマより外)なら None。"""
    if sec is None or len(t) == 0:
        return None
    half = (t[1] - t[0]) / 2 if len(t) >= 2 else 0.0
    if sec < t[0] - half or sec > t[-1] + half:
        return None
    return int(np.argmin(np.abs(t - sec)))


def trunk_length_3d(xyz: np.ndarray) -> float:
    """3D の体幹長(両肩の中点〜両腰の中点、m)の中央値。

    関節中心どうしの 3D の距離は姿勢でほとんど変わらないので、構えの静止時に真横から見た長さ(アプリのスケール)
    の代わりに使う。OBP の記録は足上げの近くから始まり、構えの静止区間が入っていないため。
    """
    sm = (xyz[:, L_SHOULDER] + xyz[:, R_SHOULDER]) / 2
    hm = (xyz[:, L_HIP] + xyz[:, R_HIP]) / 2
    length = float(np.nanmedian(np.linalg.norm(sm - hm, axis=1)))
    if not length > 0:
        raise ValueError("体幹長が測れません")
    return length


def group_by_user(pitches: list[ObpPitch]) -> dict[str, list[ObpPitch]]:
    """選手(user)ごとにまとめる。選手の並びは最初の球の順。"""
    out: dict[str, list[ObpPitch]] = {}
    for p in pitches:
        out.setdefault(p.user, []).append(p)
    return out


def representative(pitches: list[ObpPitch], foot_plant_event: str = "foot_plant") -> ObpPitch:
    """選手の代表球: 球速がその選手の中央値に最も近い1球(設計書)。同じ近さなら先の球。

    足着地(foot_plant_event)とリリースのイベントがある球から選ぶ。そういう球がなければ全球から選ぶ。
    """
    usable = [p for p in pitches
              if p.events.get(foot_plant_event) is not None and p.events.get("ball_release") is not None]
    pool = usable or pitches
    med = float(np.median([p.speed_mph for p in pool]))
    return min(pool, key=lambda p: abs(p.speed_mph - med))  # min は同点なら先の要素を返す


@dataclass
class PreparedPitch:
    """1球(打撃は1スイング)を 120Hz・真横 2D にして、アプリと同じ平滑化・正規化をかけた結果。"""

    pitch: "ObpPitch | ObpSwing"  # 打撃では ObpSwing(名前は投球のときのまま)
    t: np.ndarray  # (n,) 秒(120Hz)
    xy_m: np.ndarray  # (n, 33, 2) 真横 2D の m(smooth なら平滑化後、正規化の前)。選手 JSON に入れる
    xy: np.ndarray  # (n, 33, 2) 平滑化 → 正規化した座標(特徴量の計算用)
    scale_m: float  # スケール(3D の体幹長、m)
    index: dict[str, int | None]  # イベント → 120Hz の添字
    features: dict[str, float]
    # 選手 JSON に書くイベント(秒)。投球は元のイベントのまま。打撃は "impact" にアプリの検出ルールの時刻を足す
    events: dict[str, float | None] = field(default_factory=dict)
    # 打撃の "impact" の出どころ: "rule"(アプリと同じ検出ルール)/ "contact"(OBP のコンタクト)/ None(なし)
    impact_source: str | None = None


def as_pose_data(t: np.ndarray, xy_px: np.ndarray) -> "PoseData":
    """検出ルールを OBP で試すための PoseData(ピクセル相当の座標、点があれば visibility 1)。

    OBP にかかと・つま先はないので、足着地の検出に使うかかと・つま先の位置に足首を入れる。
    """
    from .pose_io import L_FOOT_INDEX, L_HEEL, R_FOOT_INDEX, R_HEEL, PoseData

    xy = xy_px.copy()
    for heel, toe, ankle in ((L_HEEL, L_FOOT_INDEX, L_ANKLE), (R_HEEL, R_FOOT_INDEX, R_ANKLE)):
        xy[:, heel] = xy[:, ankle]
        xy[:, toe] = xy[:, ankle]
    n = len(t)
    vis = np.where(np.isfinite(xy[:, :, 0]), 1.0, 0.0)
    fps = 1 / float(np.median(np.diff(t)))
    return PoseData(
        frame=np.arange(n), t_file=t.copy(), t_real=t.copy(), xy=xy, z=np.full((n, N_POINTS), np.nan), vis=vis,
        world=np.full((n, N_POINTS, 3), np.nan), detected=np.ones(n, dtype=bool), width=0, height=0,
        meta={"source": {"capture_fps": fps, "file_fps": fps}},
    )


def prepare_pitch(p: "ObpPitch | ObpSwing", cfg: dict, smooth: bool | None = None, motion: str = "pitching") -> PreparedPitch:
    """設計書の手順: 120Hz に間引く → 真横に正射影 →(smooth なら自分の動画と同じ平滑化)→ 正規化 → 特徴量。

    smooth を省くと cfg["obp"]["smooth"] に従う(既定は True: Butterworth 12Hz の前後両方向。decisions.md 参照)。
    スケールは 3D の体幹長(trunk_length_3d)。平滑化は m をピクセル相当(体幹長 = px_per_scale px)に直してかける
    (One Euro に切り替えたときに beta の効き方を自分の動画とそろえるため)。
    足着地は cfg["obp"]["foot_plant_event"](打撃は foot_plant_event_batting)のイベントを使う。
    motion: "pitching" / "batting"(特徴量の種類)。
    """
    if smooth is None:
        smooth = bool(cfg["obp"]["smooth"])
    from .features import batting_features, pitching_features
    from .normalize import normalize
    from .rotation3d import clean_world, rotation_features
    from .smoothing import clean_points

    oc = cfg["obp"]
    t, xyz = decimate(p.t, p.xyz, oc["src_hz"], oc["out_hz"])
    xy_m = side_view(xyz)
    scale_m = trunk_length_3d(xyz)
    px = xy_m / scale_m * oc["px_per_scale"]
    vis = np.where(np.isfinite(px[:, :, 0]), 1.0, 0.0)
    px = clean_points(px, vis, t, cfg, smooth=smooth)
    xy_m = px / oc["px_per_scale"] * scale_m
    xy = normalize(px, oc["px_per_scale"], direction=1)
    index = {k: nearest_index(t, v) for k, v in p.events.items()}
    events = dict(p.events)
    source = None
    # 3D の骨盤・肩の開きと捻じれ(ステップ9): 関節中心の 3D 座標に、2D と同じ平滑化をかけて計算する
    xyz_s = clean_world(xyz, np.where(np.isfinite(xyz[:, :, 0]), 1.0, 0.0), t, cfg, smooth=smooth)
    if motion == "pitching":
        fp = index.get(oc["foot_plant_event"])
        feats = pitching_features(xy, t, fp, index.get("ball_release"), rotation_features(xyz_s, fp))
    elif motion == "batting":
        fp = index.get(oc["foot_plant_event_batting"])
        imp, source = batting_impact(xy, t, fp, index.get("contact"), cfg)
        index["impact"] = imp
        events["impact"] = None if imp is None else (float(t[imp]) if source == "rule" else p.events["contact"])
        # 頭の移動量は OBP に頭の点がないので NaN(参考の指標)
        feats = batting_features(xy, t, fp, imp, rotation=rotation_features(xyz_s, fp))
    else:
        raise ValueError(f"motion が不明です: {motion}")
    return PreparedPitch(p, t, xy_m, xy, scale_m, index, feats, events, source)


def rule_impact(xy: np.ndarray, foot_plant: int | None, cfg: dict, hz: float) -> int | None:
    """アプリと同じインパクトの検出ルール(formlab/keyframes.py の detect_keyframes と同じ窓)を、足着地 foot_plant
    (添字)から当てる。xy は 120Hz・平滑化済みの座標。見つからなければ None。"""
    from .keyframes import shoulder_turn

    if foot_plant is None:
        return None
    kc = cfg["keyframes"]
    win_end = min(len(xy), foot_plant + int(round(kc["release_search_sec"] * hz)) + 1)
    return shoulder_turn(xy, foot_plant, win_end, int(round(kc["impact_max_search_sec"] * hz)), kc["impact_shoulder_ratio"])


def batting_impact(xy: np.ndarray, t: np.ndarray, foot_plant: int | None, contact: int | None,
                   cfg: dict) -> tuple[int | None, str | None]:
    """お手本の打撃のインパクト(添字, 出どころ)。cfg["obp"]["impact_event_batting"] が "rule" なら、足着地から
    アプリの検出ルールを当て、見つからなければ OBP のコンタクト。"contact" なら OBP のコンタクトだけ。"""
    mode = cfg["obp"]["impact_event_batting"]
    if mode == "rule":
        hz = 1 / float(np.median(np.diff(t)))
        imp = rule_impact(xy, foot_plant, cfg, hz)
        if imp is not None:
            return imp, "rule"
    elif mode != "contact":
        raise ValueError(f"impact_event_batting が不明です: {mode!r}")
    return (contact, "contact") if contact is not None else (None, None)


# ---------------------------------------------------------------------------
# 打撃(2026-12-17 ステップ8)
# ---------------------------------------------------------------------------
# 右打者の点 → MediaPipe の番号(左 = 前足・投手側)。左打者は左右を入れ替える(swap_sides)
HITTING_LANDMARK_TO_MP: dict[str, int] = {
    "lsjc": L_SHOULDER,
    "rsjc": R_SHOULDER,
    "lejc": L_ELBOW,
    "rejc": R_ELBOW,
    "lwjc": L_WRIST,
    "rwjc": R_WRIST,
    "left_hip": L_HIP,
    "right_hip": R_HIP,
    "lkjc": L_KNEE,
    "rkjc": R_KNEE,
    "lajc": L_ANKLE,
    "rajc": R_ANKLE,
}
_SWAP = {L_SHOULDER: R_SHOULDER, L_ELBOW: R_ELBOW, L_WRIST: R_WRIST, L_HIP: R_HIP, L_KNEE: R_KNEE, L_ANKLE: R_ANKLE}
_SWAP.update({v: k for k, v in list(_SWAP.items())})
# OBP 打撃のイベントの列 → 選手 JSON の名前(公式 README: 前足の接地 = 体重の 10%、足着地 = 100%、コンタクト)。
# お手本の "impact" はここでは作らず、prepare_pitch で検出ルールから決める(batting_impact)
HITTING_EVENT_COLUMNS: dict[str, str] = {
    "foot_contact": "fp_10_time",
    "foot_plant": "fp_100_time",
    "contact": "contact_time",
}
LB_TO_KG = 0.45359237
IN_TO_M = 0.0254


def hitting_mapping(side: str) -> dict[str, int]:
    """打席の左右 → OBP の点 → MediaPipe の番号。左打者は左右の名前を入れ替える(前足が MediaPipe の左になる)。"""
    if side == "R":
        return dict(HITTING_LANDMARK_TO_MP)
    if side == "L":
        return {k: _SWAP[v] for k, v in HITTING_LANDMARK_TO_MP.items()}
    raise ValueError(f"打席が不明です: {side!r}")


@dataclass
class ObpSwing:
    """OBP の1スイング。座標は右打者にそろえたもの(左打者は左右の名前を入れ替え、鏡に映した形)。"""

    session_swing: str
    user: str
    bats: str  # 元の打席 "R" / "L"
    speed_mph: float  # バットスピード(最大、マーカーから計算。metadata の bat_speed_mph_max_x)
    height_m: float
    mass_kg: float
    age_yrs: float | None
    level: str
    t: np.ndarray
    xyz: np.ndarray  # (n, 33, 3) m
    events: dict[str, float | None] = field(default_factory=dict)
    poi: dict[str, str] = field(default_factory=dict)
    exit_velo_mph: float | None = None

    @property
    def mirrored(self) -> bool:
        return self.bats == "L"

    @property
    def session_pitch(self) -> str:
        """投球と同じ処理で使うための別名。"""
        return self.session_swing


def drop_inconsistent_hitting_events(events: dict[str, float | None]) -> dict[str, float | None]:
    """コンタクトより後に記録された接地・足着地を、イベントなし(None)にする(投球の drop_inconsistent_events と同じ考え)。"""
    out = dict(events)
    imp = out.get("contact")
    if imp is not None:
        for k in ("foot_contact", "foot_plant"):
            if out.get(k) is not None and out[k] >= imp:
                out[k] = None
    return out


def load_swings(raw_dir: str | Path) -> list[ObpSwing]:
    """prep/data/raw/obp/hitting/ の3つのファイルから全スイングを読む(session_swing の順)。"""
    raw_dir = Path(raw_dir)
    header, grouped = read_landmark_groups(raw_dir / "hitting_landmarks.zip")
    meta = read_csv_by_pitch(raw_dir / "metadata.csv", "session_swing")
    poi = read_csv_by_pitch(raw_dir / "poi_metrics.csv", "session_swing")
    missing = sorted(set(grouped) - set(meta))
    if missing:
        raise ValueError(f"metadata.csv にないスイングがあります: {missing[:5]}")
    swings = []
    for key in sorted(grouped, key=_pitch_sort_key):
        m = meta[key]
        side = m["hitter_side"]
        t, xyz, events = parse_landmark_rows(header, grouped[key], hitting_mapping(side), HITTING_EVENT_COLUMNS)
        swings.append(ObpSwing(
            session_swing=key,
            user=m["user"],
            bats=side,
            speed_mph=float(m["bat_speed_mph_max_x"]),
            height_m=float(m["session_height_in"]) * IN_TO_M,
            mass_kg=float(m["session_mass_lbs"]) * LB_TO_KG,
            age_yrs=_float_or_none(m.get("athlete_age")),
            level=m["highest_playing_level"],
            t=t,
            xyz=mirror_left_handed(xyz, side),
            events=drop_inconsistent_hitting_events(events),
            poi=poi.get(key, {}),
            exit_velo_mph=_float_or_none(m.get("exit_velo_mph_x")),
        ))
    return swings


def representative_swing(swings: list[ObpSwing], foot_plant_event: str = "foot_plant") -> ObpSwing:
    """選手の代表スイング: バットスピードがその選手の中央値に最も近い1スイング(投球の代表球と同じ考え)。

    足着地(foot_plant_event)とコンタクトのイベントがあるスイングから選ぶ。なければ全スイングから選ぶ。
    """
    usable = [s for s in swings if s.events.get(foot_plant_event) is not None and s.events.get("contact") is not None]
    pool = usable or swings
    med = float(np.median([s.speed_mph for s in pool]))
    return min(pool, key=lambda s: abs(s.speed_mph - med))
