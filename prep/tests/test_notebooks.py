"""ノートブックに出力(個人の動作データのグラフ・数値)が残ったままコミットされないようにする。"""

import json
from pathlib import Path

NOTEBOOKS = sorted((Path(__file__).parent.parent / "notebooks").glob("*.ipynb"))


def test_notebooks_exist():
    assert NOTEBOOKS


def test_notebooks_have_no_outputs():
    dirty = []
    for nb in NOTEBOOKS:
        data = json.loads(nb.read_text(encoding="utf-8"))
        for cell in data["cells"]:
            if cell.get("outputs") or cell.get("execution_count"):
                dirty.append(nb.name)
                break
    assert not dirty, f"出力をクリアしてからコミットしてください: {dirty}"
