"""Non-destructive, project-scoped editorial documents.

Single source of truth: editing a draft writes the same title/body/tags/status
back into the project's own metadata and body file, so the content list, the
file view and the agent all read the same text. `.follvkit-content.json` keeps the
revision, per-platform overrides and the publish history.
"""
from pathlib import Path
import json
import shutil
import re
import threading
import time
import uuid

_LOCK = threading.RLock()
FILE = '.follvkit-content.json'
# 回收站：以下划线开头，ContentStore.list() 天然跳过，通用文件删除接口也把它当受保护目录
TRASH_DIR = '_trash'
TRASH_INDEX = '_index.json'
VARIANTS_DIR = 'variants'
MEDIA = {'.png', '.jpg', '.jpeg', '.webp', '.gif', '.mp4', '.mov', '.webm'}
IMAGE_EXTS = {'.png', '.jpg', '.jpeg', '.webp', '.gif'}
VIDEO_EXTS = {'.mp4', '.mov', '.webm'}
DRAFT_ID = re.compile(r'content-[0-9a-f]{12}')
META_FILES = ('.follvkit.json', 'meta.json')
BODY_NAMES = ('正文.txt', 'content.md', 'content.txt', '正文.md', 'post.md', 'article.md', 'note.md')
BODY_EXTS = {'.md', '.txt'}
# 中文平台名 → 发布页/后端认的 key；已是 key 的原样保留
PLATFORMS = {
    '小红书': 'xiaohongshu',
    '抖音': 'douyin',
    '快手': 'kuaishou',
    '视频号': 'weixin-channels',
    '微信视频号': 'weixin-channels',
    '公众号': 'wechat-oa',
    '微信公众号': 'wechat-oa',
    '知乎': 'zhihu',
    '掘金': 'juejin',
    'B站': 'bilibili',
    '哔哩哔哩': 'bilibili',
    '今日头条': 'toutiao',
    '头条': 'toutiao',
    '推特': 'twitter-x',
    '推特X': 'twitter-x',
}
PLATFORM_KEYS = set(PLATFORMS.values())
FORMATS = ('image', 'video', 'article', 'post')
SCHEDULE_STATES = ('pending', 'running', 'done', 'failed', 'missed')
DEFAULT_FORMAT = {
    'xiaohongshu': 'image',
    'douyin': 'video',
    'kuaishou': 'video',
    'weixin-channels': 'video',
    'bilibili': 'video',
    'zhihu': 'article',
    'juejin': 'article',
    'toutiao': 'article',
    'wechat-oa': 'article',
    'twitter-x': 'post',
}


def clean_imported_body(body, title=''):
    """去掉导入时重复的 H1 标题与文末 hashtag 行。

    笔记类 SKILL 会把标题写成 `# 标题`、把标签写成末行 `#a #b`，而 title/tags
    已经是独立字段；原样当正文会导致发布时标题和标签各出现两次。
    """
    if not isinstance(body, str):
        return ''
    lines = body.splitlines()
    first = next((i for i, line in enumerate(lines) if line.strip()), None)
    if first is not None:
        head = lines[first].strip()
        if head.startswith('#'):
            heading = head.lstrip('#').strip()
            if not title or not heading or heading == str(title).strip():
                lines = lines[first + 1:]
    # 文末连续的纯 hashtag 行（可多行）整体去掉
    def _is_tag_line(line: str) -> bool:
        parts = line.split()
        return bool(parts) and all(part.startswith('#') and len(part) > 1 for part in parts)

    tail = len(lines)
    while tail > 0:
        line = lines[tail - 1].strip()
        if not line or _is_tag_line(line):
            tail -= 1
            continue
        break
    lines = lines[:tail]
    return '\n'.join(lines).strip('\n').strip()


def normalize_platforms(value):
    """元数据里的平台（中文名、key 或列表）→ 去重后的发布 key 列表。"""
    items = value if isinstance(value, list) else [value]
    result = []
    for item in items:
        if not isinstance(item, str):
            continue
        name = item.strip()
        if not name:
            continue
        key = PLATFORMS.get(name) or (name if name in PLATFORM_KEYS else '')
        if key and key not in result:
            result.append(key)
    return result


class ContentStore:
    def __init__(self, root):
        self.root = Path(root).resolve()

    # ---- 路径与读写 ----------------------------------------------------
    def project(self, key):
        if not key or key.startswith(('.', '_')) or '/' in key or '\\' in key:
            raise ValueError('无效稿件路径')
        p = self.root / key
        if p.is_symlink() or p.resolve().parent != self.root:
            raise ValueError('无效稿件路径')
        if not p.is_dir():
            raise FileNotFoundError(key)
        return p

    def materialize(self, key):
        """懒创建：只有第一次保存/发布时才真的建目录，放弃草稿不留空壳。"""
        p = self.root / key
        if p.is_dir():
            return p
        if not DRAFT_ID.fullmatch(key):
            raise ValueError('无效稿件路径')
        with _LOCK:
            p.mkdir(parents=True, exist_ok=True)
        return p

    def read_json(self, path):
        if path.is_symlink():
            raise ValueError('不支持链接文件')
        if not path.exists():
            return {}
        value = json.loads(path.read_text(encoding='utf-8'))
        if not isinstance(value, dict):
            raise ValueError('稿件信息格式错误')
        return value

    @staticmethod
    def _atomic_text(target, text):
        tmp = target.with_name('.' + target.name + '.' + uuid.uuid4().hex[:8] + '.tmp')
        try:
            tmp.write_text(text, encoding='utf-8')
            tmp.replace(target)
        finally:
            tmp.unlink(missing_ok=True)

    def _atomic_json(self, target, data):
        self._atomic_text(target, json.dumps(data, ensure_ascii=False, indent=2))

    def _meta_path(self, p):
        """统一写到 .follvkit.json（manifest.py 约定的展示头）。

        `meta.json` 是小红书技能的严格 schema（title≤30、caption 100-300、hashtags
        5-8），回写标题/正文会直接让它校验失败；所以只在创建 .follvkit.json 时把它
        的平台/封面/成品字段搬过来，原文件保持不动。
        """
        return p / '.follvkit.json'

    def _seed_manifest(self, p):
        """首次写 .follvkit.json 时，从既有 meta.json 继承展示字段。"""
        data = {}
        legacy = p / 'meta.json'
        if legacy.is_file():
            try:
                raw = self.read_json(legacy)
            except (ValueError, OSError):
                raw = {}
            if raw:
                if raw.get('platform'):
                    data['platform'] = raw.get('platform')
                if raw.get('kind'):
                    data['kind'] = raw.get('kind')
                elif raw.get('post_format'):
                    data['kind'] = {'image': 'xhs-note', 'video': 'video'}.get(raw.get('post_format'), '')
                order = raw.get('image_order') or []
                files = [item.get('file') for item in order
                         if isinstance(item, dict) and isinstance(item.get('file'), str)]
                if files:
                    data['deliverables'] = files
                    data['cover'] = files[0]
                if raw.get('tags'):
                    data['tags'] = [str(t).lstrip('#') for t in raw['tags']]
                elif raw.get('hashtags'):
                    data['tags'] = [str(t).lstrip('#') for t in raw['hashtags']]
        return data

    def body_file(self, p):
        candidates = [f for f in sorted(p.iterdir()) if f.is_file() and not f.is_symlink()
                      and f.suffix.lower() in BODY_EXTS and not f.name.startswith('.')]
        preferred = next((f for name in BODY_NAMES for f in candidates if f.name == name), None)
        return preferred, (preferred or (candidates[0] if len(candidates) == 1 else None)), candidates

    def write_back(self, p, doc):
        """把编辑结果写回项目自身：标题/标签/状态/正文与编辑器一致。

        写入顺序固定为 正文文件 → 元数据 → .follvkit-content.json，保证最后一次
        写入的时间戳最新，`get()` 的「文件更新了」判断不会误触发。
        """
        body = doc.get('body') or ''
        # 写回「这篇内容原本的正文文件」；没有才新建 note.md。
        # 另建一份会让 note.md 与旧正文同时存在，等于又造出两份真相。
        preferred, existing, _candidates = self.body_file(p)
        target = existing or preferred or (p / 'note.md')
        if target.is_file() or body.strip():
            self._atomic_text(target, body)

        meta_path = self._meta_path(p)
        if meta_path.is_file():
            data = self.read_json(meta_path)
        else:
            data = self._seed_manifest(p)
        data['title'] = doc.get('title') or data.get('title') or p.name
        tags = [t.strip().lstrip('#') for t in str(doc.get('tags') or '').split(',') if t.strip()]
        if tags:
            data['tags'] = tags
            data['hashtags'] = ['#' + t for t in tags]
        else:
            data.pop('tags', None)
            data.pop('hashtags', None)
        status = doc.get('status')
        if status and status != 'unknown':
            data['status'] = status
            data['published'] = status == 'published'
        data['body'] = body
        data['updated_at'] = int(time.time())
        self._atomic_json(meta_path, data)

    # ---- 文档 ----------------------------------------------------------
    def _blank(self, key):
        return dict(id=key, title=key, body='', tags='', platforms=['xiaohongshu'], media=[],
                    overrides={}, status='draft', revision=0, updated=time.time(),
                    publications=[], source_files=[], import_warning='',
                    master={'title': key, 'body': '', 'tags': '', 'media': [], 'version': 0},
                    variants=[])

    def validate(self, doc, key):
        if doc.get('id') != key or not all(isinstance(doc.get(k), str) for k in ('title','body','tags','status')):
            raise ValueError('稿件信息格式错误')
        if not isinstance(doc.get('revision'), int) or not isinstance(doc.get('updated'), (int,float)):
            raise ValueError('稿件版本格式错误')
        for k in ('media', 'platforms'):
            if not isinstance(doc.get(k), list) or not all(isinstance(v, str) for v in doc[k]):
                raise ValueError('稿件列表字段格式错误')
        if not isinstance(doc.get('overrides'), dict) or not isinstance(doc.get('publications'), list):
            raise ValueError('稿件历史格式错误')
        for item in doc['publications']:
            if not isinstance(item, dict) or not all(k in item for k in ('id','platform','at','status','snapshot')):
                raise ValueError('稿件历史格式错误')
            snap = item['snapshot']
            if not isinstance(snap, dict) or not isinstance(snap.get('title'), str) or not isinstance(snap.get('body'), str) or not isinstance(snap.get('media'), list):
                raise ValueError('稿件快照格式错误')
        master = doc.get('master')
        if master is not None:
            self._validate_master(master)
        variants = doc.get('variants')
        if variants is not None:
            self._validate_variants(variants)

    @staticmethod
    def _validate_master(master):
        if not isinstance(master, dict):
            raise ValueError('母版格式错误')
        for field in ('title', 'body', 'tags'):
            if not isinstance(master.get(field), str):
                raise ValueError('母版字段格式错误')
        if not isinstance(master.get('media'), list) or not all(isinstance(v, str) for v in master['media']):
            raise ValueError('母版媒体格式错误')
        if not isinstance(master.get('version'), int):
            raise ValueError('母版版本格式错误')

    @staticmethod
    def _validate_variants(variants):
        if not isinstance(variants, list):
            raise ValueError('平台稿格式错误')
        for item in variants:
            if not isinstance(item, dict):
                raise ValueError('平台稿格式错误')
            for field in ('specId', 'platform', 'format', 'title', 'body', 'tags', 'status'):
                if not isinstance(item.get(field), str):
                    raise ValueError('平台稿字段格式错误')
            if item['format'] not in FORMATS:
                raise ValueError('平台稿形式无效')
            if not isinstance(item.get('media'), list) or not all(isinstance(v, str) for v in item['media']):
                raise ValueError('平台稿媒体格式错误')
            if not isinstance(item.get('basedOn'), int):
                raise ValueError('平台稿版本格式错误')
            if item.get('scheduledAt') is not None and not isinstance(item['scheduledAt'], (int, float)):
                raise ValueError('排期时间格式错误')
            if item.get('scheduledStatus') is not None and item['scheduledStatus'] not in SCHEDULE_STATES:
                raise ValueError('排期状态格式错误')

    def _variant_file(self, p, spec_id):
        safe = spec_id.replace('/', '-').replace('\\', '-')
        return p / VARIANTS_DIR / f'{safe}.md'

    def _write_variant_files(self, p, variants):
        folder = p / VARIANTS_DIR
        try:
            folder.mkdir(exist_ok=True)
        except OSError:
            return
        keep = set()
        for variant in variants:
            target = self._variant_file(p, variant['specId'])
            if target.is_symlink():
                continue
            self._atomic_text(target, variant.get('body') or '')
            keep.add(target.name)
        for stale in folder.glob('*.md'):
            if stale.name not in keep and not stale.is_symlink():
                stale.unlink(missing_ok=True)

    def _newer_variant_text(self, p, variant, updated):
        target = self._variant_file(p, variant['specId'])
        try:
            if target.is_symlink() or not target.is_file() or target.stat().st_size > 1000000:
                return ''
            if target.stat().st_mtime <= float(updated or 0) + 2:
                return ''
            return target.read_text(encoding='utf-8')
        except OSError:
            return ''

    def _adopt_newer_variant_files(self, p, doc):
        for variant in doc.get('variants') or []:
            text = self._newer_variant_text(p, variant, doc.get('updated'))
            if text and text != variant.get('body'):
                variant['body'] = text
                variant['bodyUpdatedExternally'] = True
                doc.setdefault('_externalVariantSpecs', []).append(variant['specId'])
                variant['basedOn'] = min(variant.get('basedOn') or 0, int(doc.get('revision') or 0))
                overrides = doc.setdefault('overrides', {})
                master_body = (doc.get('master') or {}).get('body', '')
                if text != master_body:
                    overrides[variant['platform']] = text

    def _drop_missing_media(self, doc):
        """剔除已被外部删除的素材引用，避免编辑器保存时因校验失败而卡死。"""
        missing = []
        media = [rel for rel in (doc.get('media') or []) if isinstance(rel, str)]
        kept = []
        for rel in media:
            if self._media_ok(rel):
                kept.append(rel)
            else:
                missing.append(rel)
        if missing:
            doc['media'] = kept
            doc['missing_media'] = missing
        variants = doc.get('variants') or []
        for variant in variants:
            items = [rel for rel in (variant.get('media') or []) if isinstance(rel, str)]
            clean = [rel for rel in items if self._media_ok(rel)]
            if len(clean) != len(items):
                variant['media'] = clean
                missing.extend(rel for rel in items if rel not in clean)
        if missing:
            doc['missing_media'] = list(dict.fromkeys(missing))

    def _media_inside(self, rel):
        """路径本身是否合法（在内容库内、非隐藏、扩展名允许），不要求文件存在。"""
        if not isinstance(rel, str) or not rel.strip():
            return False
        parts = Path(rel).parts
        if any(part.startswith(('.', '_')) for part in parts):
            return False
        if Path(rel).suffix.lower() not in MEDIA:
            return False
        return (self.root / rel).resolve().is_relative_to(self.root)

    def _media_error(self, rel):
        """说清楚是哪种不合法。

        只报「无效媒体路径」时，用户分不清是把别的稿的图拖进来了、
        路径带了 outputs/ 前缀、还是把 HTML 源文件当成了素材——技能
        产出经常同时给出成品和源文件，这个区分能省掉一轮猜。
        """
        if not isinstance(rel, str) or not rel.strip():
            return '无效媒体路径：路径为空'
        parts = Path(rel).parts
        suffix = Path(rel).suffix.lower()
        # 先判越界：`..` 也算「以点开头」，不先拦会误报成隐藏文件
        if not (self.root / rel).resolve().is_relative_to(self.root):
            return f'无效媒体路径：{rel} 不在内容库内（不能引用其他内容或上级目录）'
        if any(part.startswith(('.', '_')) for part in parts):
            return f'无效媒体路径：不能引用隐藏目录或文件（{rel}）'
        if suffix not in MEDIA:
            allowed = '/'.join(sorted(MEDIA))
            return (f'无效媒体路径：{suffix or "（无扩展名）"} 不是图片或视频，'
                    f'稿件只收 {allowed}；源文件可以留在 assets/ 里，但不进素材列表')
        return f'无效媒体路径：{rel}'

    def _media_ok(self, rel):
        f = self.root / rel
        return (f.resolve().is_relative_to(self.root)
                and not any(x.startswith(('.', '_')) for x in Path(rel).parts)
                and f.is_file() and not f.is_symlink() and f.suffix.lower() in MEDIA)

    @staticmethod
    def _infer_format(platform, media):
        """旧稿没有形式时，按素材推断；小红书/快手同时有图和视频才算歧义。"""
        suffixes = {Path(item).suffix.lower() for item in media if isinstance(item, str)}
        has_image = bool(suffixes & IMAGE_EXTS)
        has_video = bool(suffixes & VIDEO_EXTS)
        if platform in ('xiaohongshu', 'kuaishou'):
            if has_video and not has_image:
                return 'video', False
            if has_video and has_image:
                return DEFAULT_FORMAT.get(platform, 'image'), True
        return DEFAULT_FORMAT.get(platform, 'article'), False

    def _normalize_publications(self, doc):
        """旧发布记录没有形式字段时补上，避免同一平台的图文/视频混在一起。"""
        for item in doc.get('publications') or []:
            if not isinstance(item, dict):
                continue
            platform = PLATFORMS.get(item.get('platform') or '', item.get('platform') or '')
            if platform:
                item['platform'] = platform
            inferred = False
            if not isinstance(item.get('format'), str):
                snapshot_media = (item.get('snapshot') or {}).get('media') or []
                fmt, ambiguous = self._infer_format(platform, snapshot_media)
                item['format'] = fmt
                inferred = True
                if ambiguous:
                    item['needsReview'] = True
            if not isinstance(item.get('specId'), str):
                item['specId'] = f"{platform}/{item['format']}"
                inferred = True
            if inferred:
                item['formatInferred'] = True

    # 空标题的兜底名字。目录名往往是用户/技能起的、有意义的名称（如「家族群转发核实3步」），
    # 而「未命名内容」什么信息都没有。所以优先用目录名，只有目录名本身是自动生成的
    # content-<uuid> 时才退回占位名——保证列表、回收站、媒体库看到的是同一个名字。
    PLACEHOLDER_TITLE = '未命名内容'

    @classmethod
    def display_title(cls, key: str, title: str | None) -> str:
        """给定稿件 key 与已存的 title，返回该显示的名字。

        「未命名内容」是历史兜底写进数据的值，它本身不含信息：目录名有意义的
        （如「家族群转发核实3步」）应当用目录名，这样列表、回收站、媒体库一致。
        """
        text = (title or '').strip()
        key = (key or '').strip()
        usable_key = bool(key) and not DRAFT_ID.fullmatch(key)
        if text and not (text == cls.PLACEHOLDER_TITLE and usable_key):
            return text
        return key if usable_key else cls.PLACEHOLDER_TITLE

    def _apply_display_title(self, key, doc):
        """把兜底名字写进 master/title，让所有下游（列表、回收站、媒体库、编辑器）一致。"""
        master = doc.get('master')
        resolved = self.display_title(key, (master or {}).get('title') or doc.get('title'))
        if isinstance(master, dict):
            master['title'] = resolved
        doc['title'] = resolved
        return doc

    def _ensure_model(self, doc):
        """旧稿件没有 master/variants 时按现有字段迁移出第一版模型。

        只在读取时构造，不落盘；真正保存时才写回，避免打开即改文件。
        """
        if isinstance(doc.get('master'), dict) and isinstance(doc.get('variants'), list):
            self._normalize_publications(doc)
            return doc
        revision = int(doc.get('revision') or 0)
        title = doc.get('title') or ''
        body = doc.get('body') or ''
        tags = doc.get('tags') or ''
        media = [m for m in (doc.get('media') or []) if isinstance(m, str)]
        status = doc.get('status') if doc.get('status') in ('draft', 'ready', 'published') else 'draft'
        master = {'title': title, 'body': body, 'tags': tags, 'media': media, 'version': revision}
        platforms = [p for p in (doc.get('platforms') or []) if isinstance(p, str) and p in PLATFORM_KEYS]
        overrides = doc.get('overrides') if isinstance(doc.get('overrides'), dict) else {}
        keys = list(dict.fromkeys(platforms + [p for p in overrides if p in PLATFORM_KEYS])) or ['xiaohongshu']
        variants = []
        for platform in keys:
            fmt, ambiguous = self._infer_format(platform, media)
            variant_body = overrides.get(platform)
            if not isinstance(variant_body, str) or not variant_body.strip():
                variant_body = body
            variant = {
                'specId': f'{platform}/{fmt}',
                'platform': platform,
                'format': fmt,
                'title': title,
                'body': variant_body,
                'tags': tags,
                'media': list(media),
                'status': status,
                'basedOn': revision,
            }
            if ambiguous:
                variant['needsReview'] = True
            variants.append(variant)
        doc['master'] = master
        doc['variants'] = variants
        self._normalize_publications(doc)
        # 旧发布记录能对上平台稿的，直接标为已发布
        for variant in variants:
            if any(item.get('specId') == variant['specId'] and item.get('status') == 'published'
                   for item in doc.get('publications') or []):
                variant['status'] = 'published'
        if variants and all(v['status'] == 'published' for v in variants):
            doc['status'] = 'published'
        return doc

    def get(self, key):
        with _LOCK:
            p = self.root / key
            if not p.is_dir() and DRAFT_ID.fullmatch(key or ''):
                return self._blank(key)   # 还没保存过的新草稿
            p = self.project(key)
            if (p / FILE).exists():
                doc = self.read_json(p / FILE)
                self.validate(doc, key)
                doc = self._ensure_model(doc)
                self._adopt_newer_file(p, doc)
                self._adopt_newer_variant_files(p, doc)
                self._drop_missing_media(doc)
                self._apply_display_title(key, doc)
                return doc
            meta = self.read_json(p / '.follvkit.json') or self.read_json(p / 'meta.json')
            media = []
            order = meta.get('image_order') or meta.get('deliverables') or []
            for item in order:
                rel = item.get('file') if isinstance(item, dict) else item
                if isinstance(rel, str):
                    f = p / rel
                    if f.resolve().is_relative_to(p) and f.is_file() and not f.is_symlink() and f.suffix.lower() in MEDIA:
                        media.append(f.relative_to(self.root).as_posix())
            if not media:
                media = [f.relative_to(self.root).as_posix() for f in sorted(p.rglob('*'))
                         if f.is_file() and not f.is_symlink() and f.suffix.lower() in MEDIA
                         and not any(part.startswith(('.', '_')) for part in f.relative_to(p).parts)]
            _preferred, source, candidates = self.body_file(p)
            title = meta.get('title') or key
            body = meta.get('body') or meta.get('content') or ''
            if not isinstance(body, str):
                body = ''
            if not body and source and source.stat().st_size < 1000000:
                body = source.read_text(encoding='utf-8')
            body = clean_imported_body(body, title)
            tags = meta.get('tags') or meta.get('hashtags') or []
            if isinstance(tags, list):
                tags = ','.join(str(t).lstrip('#') for t in tags)
            platforms = normalize_platforms(meta.get('platform') or meta.get('platforms') or '小红书')
            doc = dict(id=key, title=title, body=body, tags=str(tags),
                        platforms=platforms or ['xiaohongshu'],
                        media=media, overrides={}, status=meta.get('status') or ('published' if meta.get('published') else 'unknown'),
                        revision=0, updated=p.stat().st_mtime, publications=[],
                        source_files=[f.relative_to(self.root).as_posix() for f in candidates],
                        import_warning='存在多份文档，请选择要编辑的正文' if not body and len(candidates) > 1 else '')
            # 素材被外部删掉时，读出来的引用要剔除，否则编辑器无法保存（校验会拒）
            ghost = [rel for rel in media if not self._media_ok(rel)]
            if ghost:
                media = [rel for rel in media if rel not in ghost]
                doc['media'] = media
                doc['missing_media'] = ghost
            doc = self._ensure_model(doc)
            self.validate(doc, key)
            return doc

    def _adopt_newer_file(self, p, doc):
        """正文文件比上次保存更新（例如 Agent 重写了 note.md）时，读文件而不是旧副本。"""
        _preferred, source, _candidates = self.body_file(p)
        if source is None:
            return
        try:
            if source.stat().st_size > 1000000:
                return
            mtime = source.stat().st_mtime
        except OSError:
            return
        if mtime <= float(doc.get('updated') or 0) + 2:
            return
        text = clean_imported_body(source.read_text(encoding='utf-8'), doc.get('title'))
        master = doc.get('master')
        master_stale = isinstance(master, dict) and master.get('body') != text
        if text != doc.get('body') or master_stale:
            doc['body'] = text
            if isinstance(master, dict):
                master['body'] = text
                master['version'] = int(master.get('version') or 0) + 1
                doc.setdefault('_externalBodyUpdated', True)

    # ---- 回收站 -----------------------------------------------------------
    # 只做“整篇内容”的归档/恢复/永久删除。平台稿级别的删除仍走 variants 的
    # removedVariants，两者不要混。

    @property
    def trash_root(self) -> Path:
        return self.root / TRASH_DIR

    def _trash_index_path(self) -> Path:
        return self.trash_root / TRASH_INDEX

    def _read_trash_index(self) -> list:
        path = self._trash_index_path()
        if not path.is_file():
            return []
        try:
            data = json.loads(path.read_text(encoding='utf-8'))
        except (OSError, ValueError):
            return []
        return data if isinstance(data, list) else []

    def _write_trash_index(self, items: list) -> None:
        self.trash_root.mkdir(parents=True, exist_ok=True)
        self._atomic_json(self._trash_index_path(), items)

    def list_trash(self) -> list:
        """回收站列表，按移入时间倒序。目录已不存在但索引还在的条目会被过滤掉。

        每条附加一个 cover：目录移进 _trash 后，稿件里记录的素材路径（如
        ``<id>/assets/a.jpg``）已不再指向真实位置，必须补上 ``_trash/`` 前缀，
        否则回收站里所有缩略图都是空的。
        """
        items = []
        for item in self._read_trash_index():
            key = item.get('id')
            if not isinstance(key, str) or not key:
                continue
            project = self.trash_root / key
            if not project.is_dir():
                continue
            entry = dict(item)
            entry['cover'] = self._trash_cover(key)
            # 标题以稿件当前内容为准，不用索引里的旧值：索引是归档那一刻的快照，
            # 而兜底规则可能后来变过（例如「未命名内容」改成用目录名）。
            try:
                doc = self.get_from_trash(key)
                entry['title'] = self.display_title(key, doc.get('title'))
            except (ValueError, OSError, TypeError, KeyError):
                entry['title'] = self.display_title(key, item.get('title'))
            items.append(entry)
        return sorted(items, key=lambda i: i.get('trashedAt') or 0, reverse=True)

    def _trash_cover(self, key: str) -> str:
        """回收站条目的缩略图路径（相对 outputs），没有可用图片时返回空串。"""
        try:
            doc = self.get_from_trash(key)
        except (ValueError, OSError, TypeError, KeyError):
            return ''
        media = doc.get('media') or []
        for variant in doc.get('variants') or []:
            media = [*media, *(variant.get('media') or [])]
        for rel in media:
            if not isinstance(rel, str) or not rel.lower().endswith(('.png', '.jpg', '.jpeg', '.webp', '.gif')):
                continue
            candidate = f'{TRASH_DIR}/{rel}'
            if (self.root / candidate).is_file():
                return candidate
        return ''

    def get_from_trash(self, key):
        """读取回收站里的稿件元数据（只读，不迁移回来）。"""
        p = self.trash_root / key
        target = p / FILE
        if not target.is_file():
            return {}
        doc = self.read_json(target)
        doc = self._ensure_model(doc)
        self._apply_display_title(key, doc)
        return doc

    def archive(self, key):
        """把整篇内容移入回收站。

        返回一条说明，包含将受影响的排期与日历条目数，便于前端如实告知用户。
        """
        with _LOCK:
            doc = self.get(key)          # 顺带校验存在性与可读性
            src = self.project(key)
            if (src / TRASH_DIR).exists():
                raise ValueError('该内容已在回收站中')
            self.trash_root.mkdir(parents=True, exist_ok=True)
            dest = self.trash_root / key
            if dest.exists():
                raise ValueError('回收站里已有同 ID 的内容，请先处理它')

            variants = doc.get('variants') or []
            pending = [v for v in variants if v.get('scheduledStatus') == 'pending']
            running = [v for v in variants if v.get('scheduledStatus') == 'running']
            if running:
                raise ValueError('这篇正在发布中，请等它结束后再移入回收站')

            # 归档前先断掉“还会继续发生”的副作用：未到点的排期必须清掉，
            # 否则到点扫描器会拿着快照把一篇已丢弃的内容发出去。
            for variant in pending:
                for field in ('scheduledAt', 'scheduledStatus', 'scheduledAccount', 'scheduledSnapshot'):
                    variant.pop(field, None)
            if pending and (src / FILE).is_file():
                doc['variants'] = variants
                doc.update(revision=doc['revision'] + 1, updated=time.time())
                self.write(src, doc)

            meta = {
                'id': key,
                'title': self.display_title(key, doc.get('title')),
                'trashedAt': time.time(),
                'variants': len(variants),
                'specIds': [v.get('specId') for v in variants if v.get('specId')],
                'mediaCount': len(doc.get('media') or []),
                'publications': len(doc.get('publications') or []),
                'status': doc.get('status', 'draft'),
                'cancelledSchedules': len(pending),
            }
            shutil.move(str(src), str(dest))
            index = [item for item in self._read_trash_index() if item.get('id') != key]
            index.append(meta)
            self._write_trash_index(index)
            return meta

    def restore(self, key):
        """从回收站恢复。不恢复排期与日历条目——让用户重新决定发布时间。"""
        with _LOCK:
            if not key or key.startswith(('.', '_')) or '/' in key or '\\' in key:
                raise ValueError('无效稿件路径')
            src = self.trash_root / key
            if not src.is_dir():
                raise FileNotFoundError(key)
            dest = self.root / key
            # project() 要求目录已存在，恢复时目标还不存在，这里单独做同名与越界校验
            if dest.resolve().parent != self.root:
                raise ValueError('无效稿件路径')
            if dest.exists():
                raise ValueError('内容库里已有同 ID 的内容，无法恢复')
            shutil.move(str(src), str(dest))
            index = [item for item in self._read_trash_index() if item.get('id') != key]
            self._write_trash_index(index)
            doc = self.get(key)
            # 防御：旧数据可能带着 pending 排期被归档，恢复后同样不该自动发
            for variant in doc.get('variants') or []:
                if variant.get('scheduledStatus') == 'pending':
                    for field in ('scheduledAt', 'scheduledStatus', 'scheduledAccount', 'scheduledSnapshot'):
                        variant.pop(field, None)
            return doc

    def purge(self, key):
        """永久删除回收站里的一条。只允许对回收站内条目执行。"""
        with _LOCK:
            src = self.trash_root / key
            if not src.is_dir():
                raise FileNotFoundError(key)
            shutil.rmtree(src)
            index = [item for item in self._read_trash_index() if item.get('id') != key]
            self._write_trash_index(index)
            return {'deleted': key}

    def list(self):
        result = []
        if not self.root.exists():
            return result
        for p in self.root.iterdir():
            if p.is_dir() and not p.name.startswith(('.', '_')) and not p.is_symlink():
                try:
                    result.append(self.get(p.name))
                except (ValueError, OSError, TypeError, KeyError):
                    result.append(dict(id=p.name, title=p.name, body='', media=[], platforms=[], tags='',
                                       status='unknown', updated=p.stat().st_mtime, revision=0,
                                       error='稿件信息读取失败，请查看原文件'))
        return sorted(result, key=lambda d: d['updated'], reverse=True)

    def write(self, p, doc):
        target = p / FILE
        if target.is_symlink():
            raise ValueError('不支持链接文件')
        self._atomic_json(target, doc)

    def create(self):
        """只生成草稿文档，不落盘；目录在第一次保存/发布时才创建。"""
        with _LOCK:
            key = 'content-' + uuid.uuid4().hex[:12]
            doc = self._blank(key)
            doc.update(title=self.PLACEHOLDER_TITLE, status='draft')
            return doc

    @staticmethod
    def _derive_status(variants):
        states = [v.get('status') for v in variants if v.get('status') != 'empty']
        if states and all(state == 'published' for state in states):
            return 'published'
        if any(state == 'ready' for state in states):
            return 'ready'
        return 'draft'

    def _legacy_from_model(self, master, variants):
        """把新模型镜像回旧字段，保证旧页面、导出和 Agent 仍能读到同一份内容。"""
        media = list(dict.fromkeys([*master['media'], *[m for v in variants for m in v['media']]]))
        platforms = list(dict.fromkeys([v['platform'] for v in variants]))
        overrides = {}
        for variant in variants:
            if variant['body'] != master['body']:
                overrides[variant['platform']] = variant['body']
        return {
            'title': master['title'],
            'body': master['body'],
            'tags': master['tags'],
            'media': media,
            'platforms': platforms,
            'overrides': overrides,
            'status': self._derive_status(variants),
        }

    def _reconcile_legacy(self, current, payload):
        """旧页面保存时，尽量把母版改动同步到平台稿，而不是留下分叉。"""
        old_master = current.get('master') or {
            'title': current.get('title', ''), 'body': current.get('body', ''),
            'tags': current.get('tags', ''), 'media': list(current.get('media') or []),
        }
        old_title = old_master.get('title', '')
        old_body = old_master.get('body', '')
        old_tags = old_master.get('tags', '')
        old_media = list(old_master.get('media') or [])
        new_media = list(dict.fromkeys(payload.get('media') or []))
        new_platforms = list(dict.fromkeys(payload.get('platforms') or []))
        overrides = payload.get('overrides') or {}
        variants = current.get('variants') or []
        existing = {variant['platform'] for variant in variants}
        # 同一平台已有多个形式时，旧页的 overrides[platform] 无法判断属于哪一版，
        # 这时既不新增也不改正文，避免把图文正文写进视频稿。
        multi_format = {
            platform for platform in existing
            if sum(1 for variant in variants if variant['platform'] == platform) > 1
        }
        removed = []

        # 只为「旧页面明确写了这一版正文」或「当前一个平台稿都没有」的平台补稿。
        # 否则旧页面一次保存 platforms 里的占位平台会被扩成一堆空平台稿。
        for platform in new_platforms:
            if platform in existing:
                continue
            if platform not in overrides and variants:
                continue
            if platform in multi_format:
                continue
            fmt = DEFAULT_FORMAT.get(platform, 'article')
            variants.append({
                'specId': f'{platform}/{fmt}', 'platform': platform, 'format': fmt,
                'title': payload.get('title', ''), 'body': overrides.get(platform) or payload.get('body', ''),
                'tags': payload.get('tags', ''), 'media': list(new_media),
                'status': 'draft', 'basedOn': current['revision'],
            })

        for variant in variants:
            if variant['platform'] not in new_platforms:
                # 旧页明确移除的平台：归档正文以免丢内容，然后从平台稿列表移除
                removed.append({
                    'specId': variant['specId'], 'platform': variant['platform'],
                    'format': variant['format'], 'title': variant.get('title', ''),
                    'body': variant.get('body', ''), 'tags': variant.get('tags', ''),
                    'media': list(variant.get('media') or []), 'removedAt': time.time(),
                })
                continue
            variant.pop('orphanedByLegacy', None)
            if variant.get('title') == old_title:
                variant['title'] = payload.get('title', '')
            if variant.get('body') == old_body:
                # 多形式平台无法判断 overrides 属于哪一版，只跟母版正文，不套用覆盖
                if variant['platform'] in multi_format:
                    variant['body'] = payload.get('body', '')
                else:
                    variant['body'] = overrides.get(variant['platform']) or payload.get('body', '')
            if variant.get('tags') == old_tags:
                variant['tags'] = payload.get('tags', '')
            if variant.get('media') == old_media or not variant.get('media'):
                variant['media'] = list(new_media)
            else:
                variant['media'] = [item for item in variant['media'] if item in new_media]
            variant['basedOn'] = min(variant.get('basedOn') or 0, current['revision'])
        if removed:
            current['removedVariants'] = (current.get('removedVariants') or [])[-20:] + removed
        return [variant for variant in variants if variant['platform'] in new_platforms]

    def save(self, key, payload):
        with _LOCK:
            if not isinstance(payload, dict):
                raise ValueError('稿件字段格式错误')
            current = self.get(key)
            project_dir = self.root / key
            if project_dir.is_dir() and isinstance(payload.get('master'), dict):
                _preferred, source, _candidates = self.body_file(project_dir)
                if source is not None:
                    try:
                        newer = (source.stat().st_mtime > float(current.get('updated') or 0) + 2
                                 and source.stat().st_size <= 1000000)
                        external = clean_imported_body(source.read_text(encoding='utf-8'), current.get('title')) if newer else ''
                    except OSError:
                        external = ''
                    if external and external != payload['master'].get('body'):
                        raise ValueError('正文文件已被外部修改，保存冲突，请刷新后再编辑')
            persisted = (self.root / key / FILE).exists()
            if payload.get('revision') != current['revision']:
                # 只有「从未落盘的全新草稿」允许用 revision 0 首次保存
                if not (payload.get('revision') in (0, None) and not persisted
                        and current['revision'] == 0):
                    raise ValueError('稿件保存冲突，请重新打开后再编辑')

            master = payload.get('master') if isinstance(payload.get('master'), dict) else None
            variants = payload.get('variants') if isinstance(payload.get('variants'), list) else None
            # 老页面只改 title/body 等旧字段；新页面改 master/variants。
            # 只有模型真的变了才按模型保存，否则以旧字段为准，避免把测试/旧页面的修改吞掉。
            legacy_fields = ('title', 'body', 'tags', 'media', 'platforms', 'overrides')
            legacy_changed = any(payload.get(field) != current.get(field) for field in legacy_fields)
            model_changed = ((master is not None and master != current.get('master'))
                             or (variants is not None and variants != current.get('variants')))
            has_model = (master is not None or variants is not None) and (model_changed or not legacy_changed)

            if has_model:
                if isinstance(master, dict) and not str(master.get('title') or '').strip():
                    # 空标题会让列表里出现看不见的幽灵稿；用与读取时相同的兜底规则，
                    # 否则会出现「列表叫 A、保存后叫 B」的不一致
                    master['title'] = self.display_title(key, '')
                if master is None:
                    master = {
                        'title': payload.get('title') or '',
                        'body': payload.get('body') or '',
                        'tags': payload.get('tags') or '',
                        'media': list(payload.get('media') or []),
                        'version': current['revision'],
                    }
                if variants is None:
                    variants = current.get('variants') or []
                self._validate_master(master)
                self._validate_variants(variants)
                # 越界/隐藏路径属于非法输入，直接拒绝；只是文件不存在（被外部删掉）则剔除
                for rel in [*master['media'], *[m for variant in variants for m in variant['media']]]:
                    if not self._media_inside(rel):
                        raise ValueError(self._media_error(rel))
                master['media'] = [rel for rel in master['media'] if self._media_ok(rel)]
                for variant in variants:
                    variant['media'] = [rel for rel in variant['media'] if self._media_ok(rel)]
                if project_dir.is_dir():
                    for variant in variants:
                        external = self._newer_variant_text(project_dir, variant, current.get('updated'))
                        if external and external != variant.get('body'):
                            raise ValueError(f"平台稿 {variant['specId']} 已被外部修改，保存冲突，请刷新后再编辑")
                payload = {**payload, **self._legacy_from_model(master, variants)}

            for field in ('title', 'body', 'tags'):
                if not isinstance(payload.get(field), str):
                    raise ValueError('稿件字段格式错误')
            for field in ('media', 'platforms'):
                if not isinstance(payload.get(field), list) or not all(isinstance(v, str) for v in payload[field]):
                    raise ValueError('稿件字段格式错误')
            overrides = payload.get('overrides', {})
            if not isinstance(overrides, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in overrides.items()):
                raise ValueError('平台正文格式错误')
            for rel in payload['media']:
                if not self._media_inside(rel):
                    raise ValueError(self._media_error(rel))
            payload['media'] = [rel for rel in payload['media'] if self._media_ok(rel)]

            p = self.materialize(key)
            for field in ('title', 'body', 'tags', 'media', 'platforms', 'overrides'):
                current[field] = payload.get(field, {})
            status = payload.get('status')
            if status is not None:
                if not isinstance(status, str) or not status.strip():
                    raise ValueError('稿件状态格式错误')
                current['status'] = status.strip()
            current.update(revision=current['revision'] + 1, updated=time.time(), import_warning='')

            if has_model:
                # 新编辑器删掉某一版时，正文会随 variants 一起消失。
                # 这里把“上次有、这次没有”的版本归档，保证删除可恢复。
                previous = {variant['specId']: variant for variant in (current.get('variants') or [])}
                kept = {variant['specId'] for variant in variants}
                archived = list(current.get('removedVariants') or [])
                for spec_id, old_variant in previous.items():
                    if spec_id in kept:
                        continue
                    archived.append({
                        'specId': spec_id,
                        'platform': old_variant.get('platform', ''),
                        'format': old_variant.get('format', 'article'),
                        'title': old_variant.get('title', ''),
                        'body': old_variant.get('body', ''),
                        'tags': old_variant.get('tags', ''),
                        'media': list(old_variant.get('media') or []),
                        'removedAt': time.time(),
                    })
                # 重新加回来的版本从归档里移除，避免恢复后还提示“已归档”
                if archived:
                    archived = [item for item in archived if item.get('specId') not in kept]
                if archived:
                    current['removedVariants'] = archived[-20:]
                else:
                    current.pop('removedVariants', None)
                # 母版版本只在母版内容变化时由前端递增；保存不应当把版本推到 revision，
                # 否则每次保存都会把已精修的平台稿误标成“基于旧母版”。
                if not isinstance(master.get('version'), int) or master['version'] <= 0:
                    master['version'] = current['revision'] + 1
                for variant in variants:
                    if variant.get('basedOn', 0) > master['version']:
                        variant['basedOn'] = master['version']
                current['master'] = master
                current['variants'] = variants
                current['status'] = self._derive_status(variants)
            else:
                # 旧页面保存：如果平台稿文件已被 Agent 改过，先拦住旧副本
                if project_dir.is_dir():
                    for variant in payload.get('variants') or []:
                        external = self._newer_variant_text(project_dir, variant, current.get('updated'))
                        if external and external != variant.get('body'):
                            raise ValueError(f"平台稿 {variant.get('specId')} 已被外部修改，保存冲突，请刷新后再编辑")
                # 旧页面保存：母版改动同步到平台稿；被移除的平台标 orphaned，不静默丢
                variants = self._reconcile_legacy(current, payload)
                current['master'] = {
                    'title': current['title'],
                    'body': current['body'],
                    'tags': current['tags'],
                    'media': list(current['media']),
                    'version': current['revision'],
                }
                current['variants'] = variants

            if current['status'] == 'unknown':
                current['status'] = 'draft'
            self.write_back(p, current)
            for variant in current.get('variants') or []:
                variant.pop('bodyUpdatedExternally', None)
            self._write_variant_files(p, current.get('variants') or [])
            current['updated'] = time.time()
            current.pop('_externalBodyUpdated', None)
            self.write(p, current)
            return current

    def set_schedule(self, key, spec_id, scheduled_at, account_id='default'):
        """给某个平台稿排期；scheduled_at 为 Unix 秒，None 表示取消排期。"""
        with _LOCK:
            p = self.materialize(key)
            doc = self.get(key)
            variant = next((item for item in doc.get('variants') or [] if item.get('specId') == spec_id), None)
            if variant is None:
                raise FileNotFoundError(spec_id)
            if scheduled_at is None:
                for field in ('scheduledAt', 'scheduledStatus', 'scheduledAccount', 'scheduledSnapshot'):
                    variant.pop(field, None)
                action = 'cleared'
            else:
                if not isinstance(scheduled_at, (int, float)) or scheduled_at <= 0:
                    raise ValueError('排期时间无效')
                variant['scheduledAt'] = float(scheduled_at)
                variant['scheduledStatus'] = 'pending'
                variant['scheduledAccount'] = account_id or 'default'
                # 冻结快照：排队时看到什么，到点就发什么
                variant['scheduledSnapshot'] = {
                    'title': variant.get('title', ''),
                    'body': variant.get('body', ''),
                    'tags': variant.get('tags', ''),
                    'media': list(variant.get('media') or []),
                }
                action = 'scheduled'
            doc.update(revision=doc['revision'] + 1, updated=time.time())
            doc.pop('_externalBodyUpdated', None)
            self.write(p, doc)
            return {'doc': doc, 'action': action}

    def due_schedules(self, now=None):
        """列出已到点、仍待执行的排期。"""
        current = float(now if now is not None else time.time())
        result = []
        if not self.root.exists():
            return result
        for p in self.root.iterdir():
            if not p.is_dir() or p.name.startswith(('.', '_')) or p.is_symlink():
                continue
            try:
                doc = self.get(p.name)
            except (ValueError, OSError, TypeError, KeyError):
                continue
            for variant in doc.get('variants') or []:
                if variant.get('scheduledStatus') != 'pending':
                    continue
                at = variant.get('scheduledAt')
                if isinstance(at, (int, float)) and at <= current:
                    result.append({
                        'contentId': p.name, 'specId': variant['specId'],
                        'platform': variant['platform'], 'format': variant['format'],
                        'scheduledAt': at, 'account': variant.get('scheduledAccount', 'default'),
                        'snapshot': variant.get('scheduledSnapshot') or {},
                        'contentTitle': (doc.get('master') or {}).get('title', ''),
                    })
        return sorted(result, key=lambda item: item['scheduledAt'])

    def mark_schedule(self, key, spec_id, status, message='', at=None):
        """回写排期执行结果。只有 pending/running 会进入终态，避免重复执行。

        at 可注入，便于测试让状态变更时间与 due_schedules/mark_missed 共用同一时钟。
        """
        if status not in SCHEDULE_STATES:
            raise ValueError('排期状态无效')
        with _LOCK:
            p = self.materialize(key)
            doc = self.get(key)
            variant = next((item for item in doc.get('variants') or [] if item.get('specId') == spec_id), None)
            if variant is None:
                raise FileNotFoundError(spec_id)
            variant['scheduledStatus'] = status
            variant['scheduledChangedAt'] = float(at if at is not None else time.time())
            if message:
                variant['scheduledMessage'] = message[:300]
            else:
                # 成功/重试成功时必须清掉上一次的失败原因，否则队列里会挂着
                # 「已发布 · 账号未登录」这种自相矛盾的组合，诱导用户重复发。
                variant.pop('scheduledMessage', None)
            doc.update(revision=doc['revision'] + 1, updated=time.time())
            doc.pop('_externalBodyUpdated', None)
            self.write(p, doc)
            return doc

    # 刚过点几秒不算“错过”：启动瞬间到期的排期应交给常驻扫描执行，
    # 否则 FollvKit 每次重启都会把刚好到点的排期误判成漏发。
    MISSED_GRACE_SECONDS = 120
    # 停在 running 超过这个时长视为“上次执行期间进程没活下来”，可以重新接手。
    STUCK_RUNNING_SECONDS = 600

    def clear_pending_schedule(self, key, spec_id):
        """发布成功后清掉仍挂着的排期，避免到点重复发一次。"""
        with _LOCK:
            p = self.materialize(key)
            doc = self.get(key)
            variant = next((item for item in doc.get('variants') or [] if item.get('specId') == spec_id), None)
            if variant is None or variant.get('scheduledStatus') != 'pending':
                return doc
            for field in ('scheduledAt', 'scheduledStatus', 'scheduledAccount', 'scheduledSnapshot'):
                variant.pop(field, None)
            doc.update(revision=doc['revision'] + 1, updated=time.time())
            doc.pop('_externalBodyUpdated', None)
            self.write(p, doc)
            return doc

    def recover_stuck_running(self, now=None):
        """把卡在 running 的排期收成 failed。

        为什么不自动重发：停在 running 说明上次执行期间进程没活下来，平台那边可能
        已经发成功、只是没来得及回写。自动重发会产生重复帖子，所以只标记并说明
        「结果未知，请到平台后台核对」。
        """
        current = float(now if now is not None else time.time())
        recovered = []
        if not self.root.exists():
            return recovered
        for p in self.root.iterdir():
            if not p.is_dir() or p.name.startswith(('.', '_')) or p.is_symlink():
                continue
            try:
                doc = self.get(p.name)
            except (ValueError, OSError, TypeError, KeyError):
                continue
            for variant in doc.get('variants') or []:
                if variant.get('scheduledStatus') != 'running':
                    continue
                changed = variant.get('scheduledChangedAt')
                if isinstance(changed, (int, float)) and current - changed < self.STUCK_RUNNING_SECONDS:
                    continue
                try:
                    self.mark_schedule(p.name, variant['specId'], 'failed',
                                       '上次执行中断，平台可能已发布；请到平台后台核对后再决定是否重发',
                                       at=current)
                    recovered.append({'contentId': p.name, 'specId': variant['specId'],
                                      'platform': variant.get('platform', '')})
                except (ValueError, OSError, FileNotFoundError):
                    continue
        return recovered

    def mark_missed(self, now=None):
        """启动时把明显过期的排期标成 missed，只提醒不补发。

        只处理超过宽限期的（默认 2 分钟）：这段时间内到点的仍由扫描器正常执行。
        """
        current = float(now if now is not None else time.time())
        marked = []
        for item in self.due_schedules(current):
            if current - float(item['scheduledAt']) < self.MISSED_GRACE_SECONDS:
                continue
            try:
                self.mark_schedule(item['contentId'], item['specId'], 'missed',
                                   'FollvKit 未运行期间错过了排期，需人工确认是否补发')
                marked.append(item)
            except (ValueError, OSError, FileNotFoundError):
                continue
        return marked

    def record_skill_run(self, key, run):
        """记一次技能使用（谁、改了哪一版、改前长什么样），供撤回与追溯。"""
        if not isinstance(run, dict) or not isinstance(run.get('id'), str):
            raise ValueError('技能记录格式错误')
        with _LOCK:
            p = self.materialize(key)
            doc = self.get(key)
            runs = [item for item in (doc.get('skillRuns') or []) if item.get('id') != run['id']]
            runs.insert(0, run)
            doc['skillRuns'] = runs[:30]
            doc.update(revision=doc['revision'] + 1, updated=time.time())
            doc.pop('_externalBodyUpdated', None)
            self.write(p, doc)
            return doc

    def update_publication(self, key, event_id, spec_id, fmt):
        """修正一条发布记录的形式（旧记录的形式是推断出来的时使用）。"""
        if fmt not in FORMATS or '/' not in spec_id:
            raise ValueError('发布形式无效')
        platform = spec_id.split('/', 1)[0]
        if platform not in PLATFORM_KEYS:
            raise ValueError('发布平台无效')
        with _LOCK:
            p = self.materialize(key)
            doc = self.get(key)
            event = next((item for item in doc.get('publications') or [] if item.get('id') == event_id), None)
            if event is None:
                raise FileNotFoundError(event_id)
            if event.get('platform') != platform:
                raise ValueError('发布形式与记录平台不一致')
            old_spec = event.get('specId')
            event['specId'] = spec_id
            event['format'] = fmt
            event.pop('formatInferred', None)
            event.pop('needsReview', None)
            if event.get('status') == 'published':
                variants = doc.get('variants') or []
                if old_spec and old_spec != spec_id:
                    still_used = any(
                        item is not event and item.get('specId') == old_spec
                        and item.get('status') == 'published'
                        for item in doc['publications']
                    )
                    if not still_used:
                        for variant in variants:
                            if variant.get('specId') == old_spec and variant.get('status') == 'published':
                                variant['status'] = 'draft'
                for variant in variants:
                    if variant.get('specId') == spec_id:
                        variant['status'] = 'published'
                if variants:
                    doc['status'] = self._derive_status(variants)
            doc.update(revision=doc['revision'] + 1, updated=time.time())
            doc.pop('_externalBodyUpdated', None)
            self.write(p, doc)
            return doc

    def record_publish(self, key, platform, event_id, snapshot, status='published',
                       spec_id=None, format=None, url=''):
        with _LOCK:
            p = self.materialize(key)
            doc = self.get(key)
            if any(item['id'] == event_id for item in doc['publications']):
                return doc
            platform_key = PLATFORMS.get(platform, platform)
            event = dict(id=event_id, platform=platform_key, at=time.time(), status=status, snapshot=snapshot)
            if spec_id:
                event['specId'] = spec_id
            if format:
                event['format'] = format
            if url:
                event['url'] = url
            doc['publications'].append(event)

            variants = doc.get('variants') or []
            matched_variant = None
            for variant in variants:
                matched = (spec_id and variant.get('specId') == spec_id) or (
                    not spec_id and variant.get('platform') == platform_key)
                if matched:
                    matched_variant = variant
                    if status == 'published':
                        variant['status'] = 'published'
            if spec_id is None:
                # 旧发布链路是内容级状态，保持原行为，不因迁移出的空平台稿而回退
                doc['status'] = 'published' if status == 'published' else doc.get('status', 'draft')
            elif matched_variant is not None:
                doc['status'] = self._derive_status(variants)
            elif status == 'published':
                # 新链路按平台稿记录；没有对应稿时补一条，避免历史缺失
                fmt = format or DEFAULT_FORMAT.get(platform_key, 'article')
                variants.append({
                    'specId': spec_id or f'{platform_key}/{fmt}',
                    'platform': platform_key, 'format': fmt,
                    'title': snapshot.get('title', ''), 'body': snapshot.get('body', ''),
                    'tags': snapshot.get('tags', ''), 'media': list(snapshot.get('media') or []),
                    'status': 'published', 'basedOn': doc['revision'],
                })
                doc['variants'] = variants
                doc['status'] = self._derive_status(variants)

            doc.update(revision=doc['revision'] + 1, updated=time.time())
            self.write_back(p, doc)
            self._write_variant_files(p, doc.get('variants') or [])
            doc['updated'] = time.time()
            doc.pop('_externalBodyUpdated', None)
            self.write(p, doc)
            return doc
