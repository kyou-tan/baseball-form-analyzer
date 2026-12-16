"""野球フォーム解析の分析ライブラリ(ステップ2〜: 読み込み・平滑化・正規化・角度)。

処理の順番(docs/decisions.md 2026-12-16 ステップ2):
  1. pose_io.load_pose     書き出し JSON を読む。座標はピクセル(縦横比を補正)、y は下が正
  2. smoothing.clean_points visibility の低い点を欠損 → 短い欠損を線形補間 → 平滑化(Butterworth の前後両方向)
  3. normalize.normalize    両腰の中点を原点に、スケール(体幹長)で割り、投球方向を +x に揃える
  4. angles                 関節角度・体幹の前傾など
"""
