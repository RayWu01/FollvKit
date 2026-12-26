# 爆款拆解通用输出契约

后端把 Skill 输出归一成同一份通用结果，再交给前端通用渲染器。

## 通用结果结构

```json
{
  "title": "作品标题",
  "summary": "一句话结论（可选）",
  "markdown": "完整 Markdown（可选）",
  "sections": [
    {
      "id": "section-id",
      "title": "分节标题",
      "markdown": "这一节的 Markdown 正文",
      "items": [],
      "evidence": []
    }
  ],
  "extras": {
    "ideas": [
      {
        "id": "idea-id",
        "title": "衍生选题标题",
        "angle": "切入角度",
        "audience": "目标受众",
        "risk": "风险",
        "sourceQuote": "来源原话",
        "evidence": []
      }
    ],
    "sources": [
      {
        "id": "ev-id",
        "materialId": "材料 ID",
        "kind": "材料类型",
        "source": "来源",
        "quote": "材料原文摘录"
      }
    ]
  },
  "missing": []
}
```

## 兼容形态

- 直接返回 Markdown：后端按 `##` 标题解析为 `sections`，保留完整 `markdown`。
- 返回不同字段名的 JSON（例如 `hook` / `structure` / `whyViral` / `template`）：后端把每个顶层字段转成一个通用分节并渲染为可读 Markdown。
- 只有 `ideas` 或 `sources` 时也会保留在 `extras` 中。
- 材料不足时使用「材料不足，无法判断（缺：…）；请补充缺失材料后再分析」。
