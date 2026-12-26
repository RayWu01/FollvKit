"""Read only the opened note's visible engagement and comment threads."""
import re
from datetime import datetime, timedelta, timezone


def count(label):
    match = re.fullmatch(r"([0-9]+(?:\.[0-9]+)?)(万|[wW]|亿)?\+?", str(label).strip().replace(",", ""))
    if not match:
        return None
    unit = match[2]
    return round(float(match[1]) * (100000000 if unit == "亿" else 10000 if unit else 1))


_READ = """() => {
  const root = document.querySelector('#noteContainer') || document.querySelector('.note-container')
  if (!root || root.querySelector('.login-modal,.captcha-container')) return null
  const text = (el,s) => el.querySelector(s)?.innerText.trim() || ''
  const bar = root.querySelector('.collect-wrapper')?.closest('.left') || root.querySelector('.engage-bar')
  const comments = [...root.querySelectorAll('.comments-container .comment-item')].map(el => ({
    id: el.id, user: text(el,'.author .name') || text(el,'.author'),
    text: text(el,'.content'), time: text(el,'.date'), likes: text(el,'.like-wrapper .count'),
    author: !!el.querySelector('.author .tag-author,.author .author-tag') || /(?:^|\\s)作者$/.test(text(el,'.author')),
    parent: el.closest('.reply-container')?.closest('.parent-comment')?.querySelector('.comment-item')?.id || ''
  }))
  return {comments, published: text(root,'.note-content .date,.bottom-container .date'),
    labels: {likes:bar && text(bar,'.like-wrapper .count'), collects:bar && text(bar,'.collect-wrapper .count'),
      comments:(bar && text(bar,'.chat-wrapper .count')) || text(root,'.comments-container .total').replace(/[^0-9.万亿]/g,'')}}
}"""


def sample(page, limit):
    rows, values, labels = {}, {}, {}
    start = page.url
    published = ""
    idle = 0
    for _ in range({20: 8, 100: 26, 300: 65}[limit]):
        if page.url != start:
            break
        batch = page.evaluate(_READ)
        if not batch:
            break
        published = batch["published"] or published
        before = len(rows)
        for k, label in batch["labels"].items():
            n = count(label)
            if n is not None:
                values[k], labels[k] = n, label
        for item in batch["comments"]:
            if not item["text"] or len(rows) >= limit:
                continue
            key = item["id"] or str((item["user"],item["time"],item["text"],item["parent"]))
            item["id"] = key
            likes = count(item.pop("likes"))
            if likes is not None:
                item["likes"] = likes
            rows[key] = item
        if len(rows) >= limit or (len(rows) >= values.get("comments", limit) and values):
            break
        idle = idle + 1 if len(rows) == before else 0
        if idle >= 4:
            break
        page.evaluate("""deep => {
          const root = document.querySelector('#noteContainer,.note-container')
          const more = deep && root?.querySelector('.comments-container .reply-container .show-more')
          if (more && /展开.*回复/.test(more.innerText)) more.click()
          else root?.querySelector('.note-scroller')?.scrollBy(0, 950)
        }""", limit > 20)
        page.wait_for_timeout(500)
    return dict(values=values, labels=labels, published=published, comments=list(rows.values()), limit=limit)


def save(store, wid, data):
    old = {m["slot"]:m for m in store.list_materials(wid)}
    now = datetime.now(timezone(timedelta(hours=8)))
    stamp = now.isoformat(timespec="milliseconds")
    def write(kind, title, text, meta):
        previous = old.get(kind, {})
        if previous.get("confirmed") or previous.get("source") == "manual":
            return
        store.upsert_material(wid, slot=kind, kind=kind, source="platform", title=title,
                              text=text, meta=meta, status="available")
    rows = data.get("comments", [])
    if rows and len(rows) >= old.get("comments", {}).get("meta", {}).get("sample_size", 0):
        lines = []
        for c in rows:
            who = "作者" if c.get("author") else "读者"
            likes = f" · {c['likes']}赞" if "likes" in c else ""
            parent = next((n for n,r in enumerate(rows,1) if r["id"] == c.get("parent")),None)
            thread = f" → #{parent}" if parent else ""
            lines.append(f"#{len(lines)+1}{thread} [{who}{'回复' if c.get('parent') else ''}{likes}] {c['text']}")
        write("comments","评论样本","\n".join(lines),dict(comments=rows,sample_size=len(rows),
              sampling="页面顺序，含可见回复", sampled_at=stamp, limit=data.get("limit")))
    v = data.get("values", {})
    if not v:
        return
    derived = {}
    keys = ("likes", "collects", "comments")
    if v.get("likes"):
        for k,label in (("collects","藏赞比"), ("comments","评赞比")):
            if k in v:
                derived[label] = f"{v[k]/v['likes']:.1%}"
    published = data.get("published","")
    if all(k in v for k in keys):
        total = sum(v[k] for k in keys)
        derived["总互动"] = total
        prev = old.get("metrics",{}).get("meta",{}).get("derived",{}).get("总互动")
        if prev is not None:
            derived["互动增量"] = total - prev
        match = re.search(r"(?:(\d{4})-)?(\d{1,2})-(\d{1,2})",published)
        if match and "编辑" not in published:
            try:
                day = now.date().replace(year=int(match[1] or now.year),month=int(match[2]),day=int(match[3]))
                if not match[1] and day > now.date():
                    day = day.replace(year=day.year-1)
                age = (now.date()-day).days
                if age >= 0:
                    derived["日均互动"] = round(total/(age+1),1)
            except ValueError:
                pass
    labels = data.get("labels",{})
    approx = any(re.search(r"[万亿wW+]",s) for s in labels.values())
    text = "\n".join([f"{k}: {labels.get(k,n)}" for k,n in v.items()] +
                     [f"{k}: {n}" for k,n in derived.items()] + [stamp])
    write("metrics","互动数据",text,dict(values=v,derived=derived,labels=labels,published=published,
          sampled_at=stamp,window="页面累计值" + ("（约数）" if approx else "")))
