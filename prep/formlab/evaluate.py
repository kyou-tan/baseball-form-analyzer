"""自動検出と、利用者が手で付けた正解データ(prep/data/truth/<動画名>.csv)を比べて採点する。

設計書「精度の検証計画」の合格基準(初期案):
  1球ごとの分割   全球を検出し、誤検出なし
  キーフレーム検出 30fps換算で±2コマ以内

「30fps換算で±2コマ」は、実時間で ±2/30 秒 = ±66.7ms と読む(撮影120fpsなら ±8コマ)。
設計書を書いた時点では 30fps で撮る前提だったため。より厳しい目安として 120fps の ±2コマ(±16.7ms)も並べて出す。
"""

from __future__ import annotations

import csv
from dataclasses import dataclass, field
from pathlib import Path

KEYFRAME_COLUMNS = ("peak_knee", "foot_plant", "release", "impact")


@dataclass
class TruthRep:
    """正解データの1球。値はコマ番号(空欄は None)。"""

    rep: int
    start: int
    end: int
    keyframes: dict[str, int | None]
    memo: str = ""


def _int_or_none(s: str | None) -> int | None:
    s = (s or "").strip().lstrip("#")
    return int(s) if s else None


def load_truth(path: str | Path) -> list[TruthRep]:
    """正解データの CSV を読む(UTF-8、BOM 付きでもよい)。start・end が空の行はエラー。"""
    reps: list[TruthRep] = []
    with open(path, encoding="utf-8-sig", newline="") as f:
        for row in csv.DictReader(f):
            if not any((v or "").strip() for v in row.values()):
                continue  # 空行
            start, end = _int_or_none(row.get("start")), _int_or_none(row.get("end"))
            if start is None or end is None:
                raise ValueError(f"start・end が空です: {row}")
            if end < start:
                raise ValueError(f"end が start より前です: {row}")
            reps.append(
                TruthRep(
                    rep=int(row["rep"]),
                    start=start,
                    end=end,
                    keyframes={k: _int_or_none(row.get(k)) for k in KEYFRAME_COLUMNS},
                    memo=(row.get("memo") or "").strip(),
                )
            )
    return reps


@dataclass
class SegmentScore:
    matches: list[tuple[int, int]]  # (正解の添字, 検出の添字)
    missed: list[int]  # 検出できなかった正解の添字
    false: list[int]  # 正解と重ならない検出の添字
    not_covered: list[tuple[int, str]]  # 2段目の範囲に入りきらなかった正解(添字, 説明)
    truth: list[TruthRep]
    detected: list[tuple[int, int]]  # 検出の (開始, 終了) コマ番号

    @property
    def passed(self) -> bool:
        return not self.missed and not self.false

    def report(self) -> str:
        lines = [f"分割の採点: 正解 {len(self.truth)} 球、検出 {len(self.detected)} 球、一致 {len(self.matches)}、"
                 f"見逃し {len(self.missed)}、誤検出 {len(self.false)} → {'合格' if self.passed else '不合格'}"]
        for ti, di in self.matches:
            tr, (a, b) = self.truth[ti], self.detected[di]
            lines.append(f"  {tr.rep}球目 正解 #{tr.start}〜#{tr.end} ⇔ 検出 #{a}〜#{b}")
        for ti in self.missed:
            tr = self.truth[ti]
            lines.append(f"  見逃し: {tr.rep}球目 #{tr.start}〜#{tr.end}")
        for di in self.false:
            a, b = self.detected[di]
            lines.append(f"  誤検出: #{a}〜#{b}")
        for ti, msg in self.not_covered:
            lines.append(f"  2段目の範囲が足りない: {self.truth[ti].rep}球目 {msg}")
        return "\n".join(lines)


def score_segments(segments, truth: list[TruthRep], stage2_ranges: list[tuple[int, int]] | None = None) -> SegmentScore:
    """検出した区間(start_frame・end_frame を持つもの)と正解の区間を、重なりで対応づける。

    1つの正解には、重なりが最も大きい検出を1つだけ対応させる(貪欲法)。
    stage2_ranges を渡すと、各正解の開始〜終了が対応する2段目の範囲に入っているかも確かめる。
    """
    det = [(int(s.start_frame), int(s.end_frame)) for s in segments]
    pairs = []
    for ti, tr in enumerate(truth):
        for di, (a, b) in enumerate(det):
            ov = min(b, tr.end) - max(a, tr.start) + 1
            if ov > 0:
                pairs.append((ov, ti, di))
    pairs.sort(reverse=True)
    used_t: set[int] = set()
    used_d: set[int] = set()
    matches = []
    for _, ti, di in pairs:
        if ti in used_t or di in used_d:
            continue
        used_t.add(ti)
        used_d.add(di)
        matches.append((ti, di))
    matches.sort()
    not_covered = []
    if stage2_ranges is not None:
        for ti, di in matches:
            tr, (r0, r1) = truth[ti], stage2_ranges[di]
            if tr.start < r0 or tr.end > r1:
                not_covered.append((ti, f"正解 #{tr.start}〜#{tr.end}、2段目 #{r0}〜#{r1}"))
    return SegmentScore(
        matches=matches,
        missed=[i for i in range(len(truth)) if i not in used_t],
        false=[i for i in range(len(det)) if i not in used_d],
        not_covered=not_covered,
        truth=truth,
        detected=det,
    )


@dataclass
class KeyframeScore:
    tol_ms: float
    strict_ms: float
    fps_real: float
    # キーフレームの種類 → [(何球目, 正解, 検出, 差のコマ数)]
    rows: dict[str, list[tuple[int, int, int | None, int | None]]] = field(default_factory=dict)

    def summary(self, name: str) -> tuple[int, int, int, float]:
        """(採点した球数, 基準内の数, 厳しい目安の内の数, 差の絶対値の平均 ms)。検出なしは基準外に数える。"""
        rows = self.rows.get(name, [])
        n = len(rows)
        ms = [abs(d) / self.fps_real * 1000 for _, _, _, d in rows if d is not None]
        ok = sum(1 for _, _, _, d in rows if d is not None and abs(d) / self.fps_real * 1000 <= self.tol_ms + 1e-9)
        strict = sum(1 for _, _, _, d in rows if d is not None and abs(d) / self.fps_real * 1000 <= self.strict_ms + 1e-9)
        return n, ok, strict, (sum(ms) / len(ms) if ms else float("nan"))

    @property
    def passed(self) -> bool:
        return all(self.summary(k)[1] == self.summary(k)[0] for k in self.rows)

    def report(self) -> str:
        to_frames = lambda ms: ms / 1000 * self.fps_real  # noqa: E731
        lines = [f"キーフレームの採点(基準 ±{self.tol_ms:.1f}ms = 120fps で ±{to_frames(self.tol_ms):.0f}コマ、"
                 f"厳しい目安 ±{self.strict_ms:.1f}ms = ±{to_frames(self.strict_ms):.0f}コマ)"]
        for name, rows in self.rows.items():
            n, ok, strict, mean_ms = self.summary(name)
            lines.append(f"  {name}: 基準内 {ok}/{n}、厳しい目安の内 {strict}/{n}、差の平均 {mean_ms:.1f}ms")
            for rep, tv, dv, diff in rows:
                if dv is None:
                    lines.append(f"    {rep}球目 正解 #{tv} 検出なし")
                else:
                    lines.append(f"    {rep}球目 正解 #{tv} 検出 #{dv} 差 {diff:+d}コマ({diff / self.fps_real * 1000:+.1f}ms)")
        lines.append("→ " + ("合格" if self.passed else "不合格"))
        return "\n".join(lines)


def score_keyframes(found: dict[int, dict[str, int | None]], truth: list[TruthRep], fps_real: float,
                    tol_ms: float, strict_ms: float, names: tuple[str, ...] = KEYFRAME_COLUMNS,
                    alias: dict[str, str] | None = None) -> KeyframeScore:
    """found: {何球目: {キーフレーム名: コマ番号}}。正解が空欄のキーフレームは採点しない。

    alias は {正解の列名: 検出の名前}(例: タオルのリリースを wrist_passes_head と比べる)。
    """
    alias = alias or {}
    ks = KeyframeScore(tol_ms=tol_ms, strict_ms=strict_ms, fps_real=fps_real)
    for name in names:
        rows = []
        for tr in truth:
            tv = tr.keyframes.get(name)
            if tv is None:
                continue
            dv = found.get(tr.rep, {}).get(alias.get(name, name))
            rows.append((tr.rep, tv, dv, None if dv is None else dv - tv))
        if rows:
            ks.rows[name if name not in alias else f"{name}({alias[name]})"] = rows
    return ks
