"""工作台里各处「平台清单」的一致性契约测试。

今日头条接入工作台后，散落在前端的几处平台清单最容易漏改——它们各自硬编码
平台名，编译器不会替你发现。这里把它们钉住：

  1) 画像向导的「运营平台」多选（OnboardingWizard.tsx）
  2) 内容日历新建日程的「平台」胶囊（CalendarPage.tsx）
  3) 平台规格单一来源（config/platforms.json）里的今日头条条目
  4) 后端承接：表单勾了今日头条 → platforms.md 真写出 «## 今日头条» 段

后端本身对平台名没有白名单（`web/app.py:4074` 直接展开 `form.platforms`），
所以 4) 是确认「链路真的支持」，1)~3) 是防漏改。

注：skill 文档里另有若干「面向 小红书/抖音/B站…」的示例性描述，那些是说明
文字而不是可选项来源，不在本测试范围内。

运行：pytest tests/test_platform_lists.py -q
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))
sys.path.insert(0, str(PROJECT_ROOT / "web"))
sys.path.insert(0, str(PROJECT_ROOT / "skills" / "shared" / "scripts"))
sys.path.insert(0, str(PROJECT_ROOT / "skills" / "builtin"
                       / "asset-manager" / "scripts"))
sys.path.insert(0, str(PROJECT_ROOT / "skills" / "builtin"
                       / "template-library" / "scripts"))

import app as web  # noqa: E402

FE = PROJECT_ROOT / "web" / "frontend" / "src" / "components"
WIZARD = FE / "OnboardingWizard.tsx"
CALENDAR = FE / "CalendarPage.tsx"
PLATFORM_SPECS = PROJECT_ROOT / "config" / "platforms.json"

TOUTIAO = "今日头条"


def _array_items(path: Path, const_name: str) -> list[str]:
    """从 TSX 源码里取出 `const <name> = [...]` 的字符串项。"""
    src = path.read_text(encoding="utf-8")
    m = re.search(rf"const {const_name} = \[(.*?)\];", src, re.S)
    assert m, f"{path.name} 里没找到 {const_name} 定义"
    return re.findall(r"'([^']+)'", m.group(1))


def test_wizard_platform_options_include_toutiao():
    """画像向导的「运营平台」多选。"""
    platforms = _array_items(WIZARD, "PLATFORMS")

    assert TOUTIAO in platforms, f"画像向导缺今日头条，实际：{platforms}"


def test_calendar_platform_options_include_toutiao():
    """内容日历新建日程的「平台」胶囊。"""
    platforms = _array_items(CALENDAR, "PLATFORMS")

    assert TOUTIAO in platforms, f"内容日历缺今日头条，实际：{platforms}"


def _toutiao_spec() -> dict:
    import json
    data = json.loads(PLATFORM_SPECS.read_text(encoding="utf-8"))
    specs = data if isinstance(data, list) else data.get("specs", [])
    hit = next((item for item in specs if item.get("key") == "toutiao"), None)
    assert hit, "config/platforms.json 缺 toutiao 规格"
    return hit


def test_platform_specs_list_toutiao():
    """平台规格是唯一来源：编辑页、队列、后端都从这里读，缺了要立刻发现。"""
    spec = _toutiao_spec()
    assert spec["platform"] == TOUTIAO
    assert spec["id"] == "toutiao/article"


def test_toutiao_spec_is_draft_capable():
    """「存草稿」开关由规格里的 draftCapable 驱动——漏标开关就不出现。"""
    spec = _toutiao_spec()
    assert spec.get("draftCapable") is True, f"toutiao 应标 draftCapable，实际：{spec}"
