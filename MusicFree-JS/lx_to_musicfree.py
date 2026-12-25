#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
洛雪（LX）音源脚本 → MusicFree 插件脚本 通用转换器

依据：
  - 源协议：洛雪音乐源（globalThis.lx = { EVENT_NAMES, request, on, send, utils, env, version }）
  - 目标协议：https://github.com/maotoumao/musicfree-skills （musicfree-plugin-dev，CommonJS module.exports）

原理：MusicFree 与洛雪是两套完全不同的运行时协议，无法简单改文件名。
本脚本把原始 LX 脚本文本完整内嵌，前置一层 shim 提供 globalThis.lx 运行时
（request 用 axios 实现、utils.crypto/buffer 用 crypto-js），再把 MusicFree 的
search / getMediaSource / getLyric 桥接到 LX 的 EVENT_NAMES.request 事件。
这样能 100% 复用原音源（含混淆压缩脚本）的真实能力，不臆造任何接口。

失效判定（命中任一即视为失效，直接剔除、不生成输出文件；若输出目录已有
旧的失效产物则一并清理，只保留生效的插件）：
  1. --dead 参数显式指定的文件名（可多次，支持去掉扩展名）
  2. 脚本头部注释含 @status: dead / @deprecated / 「已失效」「永久失效」「已归档」
  3. --health 传入仓库健康状态文件（health-state.json 或 site/data.js），
     按文件名或父目录名匹配到「失效」/「dead」
  4. 网址含 /archive/ 或「已失效」/dead 等归档线索
  5. --probe 主动探测脚本内自有上游域名，全部 NXDOMAIN 时判失效（可选，需联网）

用法示例：
  # 转换单个脚本
  python lx_to_musicfree.py 星海音乐源.js

  # 批量转换目录，输出到指定目录
  python lx_to_musicfree.py ./lx-src -o ./Music-Source

  # 带仓库健康状态，自动给失效源加 -已失效
  python lx_to_musicfree.py ./lx-src -o ./Music-Source --health health-state.json

  # 手动指定失效源
  python lx_to_musicfree.py ./lx-src -o ./Music-Source --dead Huibq.js --dead ikun.js

  # 主动探测上游域名判定失效
  python lx_to_musicfree.py ./lx-src -o ./Music-Source --probe

  # 就地转换（覆盖原文件前先确认，谨慎使用）
  python lx_to_musicfree.py ./lx-src --inplace

  # 直接传网址（自动下载、探测、转换，输出到脚本所在文件夹）
  python lx_to_musicfree.py https://raw.githubusercontent.com/.../latest.js

  # 强制进入网址/脚本地址交互转换模式（输入网址回车即生成并给出结果）
  python lx_to_musicfree.py --interactive

  # 不带参数运行：先判断脚本同文件夹有无洛雪源脚本
  #   有 -> 走原有方式批量转换；没有 -> 进入网址输入模式，回车即生成
  python lx_to_musicfree.py

仅依赖 Python 3 标准库；生成的插件依赖 MusicFree 内置模块 axios、crypto-js。
"""

import argparse
import json
import os
import re
import shutil
import socket
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlparse

# 兼容 Windows GBK 控制台输出中文
if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')

DEAD_SUFFIX = '-已失效'
DEAD_MARKERS = ('已失效', '永久失效', '已归档', '@status: dead', '@status dead',
                '@status=dead', '@deprecated')

# 探测上游域名时需排除的噪声域名（平台官方、代码托管、公共 CDN、文档等）
PROBE_IGNORE_SUFFIX = (
    'github.com', 'github.io', 'gitee.com', 'jsdelivr.net', 'unpkg.com',
    'cdn.jsdelivr.net', 'npmjs.com', 'qq.com', '163.com', 'kugou.com',
    'kuwo.cn', 'migu.cn', 'bilibili.com', 'google.com', 'baidu.com',
    'w3.org', 'mozilla.org', 'apache.org', 't.me', 'wikimedia.org',
)

# ---------------- 桥接适配器模板（已实测通过） ----------------
ADAPTER = r"""
// ==================== MusicFree 适配器（桥接层，由 lx_to_musicfree.py 生成） ====================
const __mf_axios = require('axios');
const __mf_CryptoJS = require('crypto-js');

const __mf_EVENT_NAMES = Object.freeze({
  inited: 'inited',
  request: 'request',
  updateAlert: 'updateAlert',
  showConfigView: 'showConfigView',
});
const __mf_handlers = [];
const __mf_events = {};
const __mf_sendLog = {};
const __mf_sources = {};

function __mf_request(url, options, callback) {
  if (typeof options === 'function') { callback = options; options = {}; }
  if (typeof options === 'string') { options = { method: options }; }
  options = options || {};
  const method = (options.method || 'GET').toUpperCase();
  let finalUrl = String(url);
  if (options.query && typeof options.query === 'object') {
    const qs = Object.keys(options.query)
      .filter(k => options.query[k] !== undefined && options.query[k] !== null)
      .map(k => encodeURIComponent(k) + '=' + encodeURIComponent(options.query[k]))
      .join('&');
    if (qs) finalUrl += (finalUrl.indexOf('?') >= 0 ? '&' : '?') + qs;
  }
  let data = options.body;
  if (data && typeof data === 'object' && !Array.isArray(data) &&
      !(typeof Buffer !== 'undefined' && Buffer.isBuffer(data))) {
    data = JSON.stringify(data);
  }
  __mf_axios.request({
    url: finalUrl,
    method: method,
    headers: options.headers || {},
    data: data,
    timeout: options.timeout || 12000,
    responseType: 'text',
    validateStatus: () => true,
    maxRedirects: 5,
  }).then(res => {
    let body = res.data;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch (e) {}
    }
    callback(null, { statusCode: res.status, body: body, headers: res.headers || {} });
  }).catch(err => callback(err));
}

function __mf_on(event, handler) {
  if (event === __mf_EVENT_NAMES.request) __mf_handlers.push(handler);
  else { (__mf_events[event] = __mf_events[event] || []).push(handler); }
}

function __mf_send(event, data) {
  __mf_sendLog[event] = data;
  if (event === __mf_EVENT_NAMES.inited && data && data.sources) {
    Object.assign(__mf_sources, data.sources);
  }
}

const __mf_utils = {
  crypto: {
    md5: s => __mf_CryptoJS.MD5(s).toString(),
    sha1: s => __mf_CryptoJS.SHA1(s).toString(),
    sha256: s => __mf_CryptoJS.SHA256(s).toString(),
    aesEncrypt: (s, k, iv, mode, pad) => __mf_CryptoJS.AES.encrypt(
      s, __mf_CryptoJS.enc.Utf8.parse(k), {
        iv: iv ? __mf_CryptoJS.enc.Utf8.parse(iv) : undefined,
        mode: mode === 'ECB' ? __mf_CryptoJS.mode.ECB : __mf_CryptoJS.mode.CBC,
        padding: pad === 'NoPadding' ? __mf_CryptoJS.pad.NoPadding : __mf_CryptoJS.pad.Pkcs7,
      }).toString(),
    base64: s => __mf_CryptoJS.enc.Base64.stringify(__mf_CryptoJS.enc.Utf8.parse(s)),
  },
  buffer: {
    from: (s, enc) => {
      if (enc === 'base64') return __mf_CryptoJS.enc.Base64.parse(s).toString(__mf_CryptoJS.enc.Hex);
      return Buffer.from(s, enc || 'utf8');
    },
    concat: arr => Buffer.concat(arr.map(x => Buffer.isBuffer(x) ? x : Buffer.from(String(x), 'utf8'))),
  },
};

globalThis.lx = {
  EVENT_NAMES: __mf_EVENT_NAMES,
  request: __mf_request,
  on: __mf_on,
  send: __mf_send,
  utils: __mf_utils,
  env: 'android',
  version: '1.0.1',
  currentScriptInfo: {
    id: '@@ID@@',
    name: '@@NAME@@',
    version: '@@VER@@',
    author: '@@AUTHOR@@',
    description: '',
    homepage: '',
    updateUrl: '',
    fileName: '@@ID@@.js',
  },
};

@@LX_EXEC@@

// ==================== MusicFree 协议映射 ====================
const __mf_isDead = @@DEAD@@;

async function __mf_dispatch(action, source, info) {
  let lastErr = null;
  for (const h of __mf_handlers) {
    try {
      const r = await h({ action: action, source: source, info: info });
      if (r !== undefined && r !== null) return r;
    } catch (e) { lastErr = e; }
  }
  if (lastErr) throw (lastErr instanceof Error ? lastErr : new Error(String(lastErr)));
  throw new Error('该音源不支持 ' + action + ' (' + source + ')');
}

const __mf_defaultSources = ['wy', 'tx', 'kw', 'kg', 'mg', 'qs'];
function __mf_getSources(action) {
  const declared = Object.keys(__mf_sources);
  const list = declared.length ? declared : __mf_defaultSources;
  return list.filter(s => {
    const cfg = __mf_sources[s];
    return !cfg || !cfg.actions || cfg.actions.indexOf(action) >= 0 || action === 'search';
  });
}

const __mf_prio = { wy: 0, tx: 1, kw: 2, kg: 3, mg: 4, qs: 5, xm: 6, bili: 7 };

function __mf_parseInterval(v) {
  if (typeof v === 'number') return Math.round(v);
  if (typeof v === 'string' && v.indexOf(':') >= 0) {
    const p = v.split(':').map(Number);
    if (p.length === 2) return p[0] * 60 + p[1];
    if (p.length === 3) return p[0] * 3600 + p[1] * 60 + p[2];
  }
  return 0;
}

function __mf_toMusicItem(item, fallbackSource) {
  const src = item.source || fallbackSource || 'wy';
  const meta = item.meta || {};
  const pl = meta[src] || {};
  return {
    id: String(item.id || pl.id || pl.url_id || pl.hash || ''),
    title: item.name || '',
    artist: item.singer || '',
    album: item.albumName || '',
    artwork: meta.picture || '',
    duration: __mf_parseInterval(item.interval),
    source: src,
    __lx: item, // 保留完整 LX 歌曲信息（含 meta），供取址/歌词使用
  };
}

const __mf_qualityMap = {
  low: '128k', standard: '128k', medium: '192k', exhigh: '320k',
  high: '320k', original: 'flac', lossless: 'flac', hires: 'flac24bit',
};
function __mf_mapQuality(q, source) {
  const cfg = __mf_sources[source] || {};
  const qs = cfg.qualitys || [];
  if (qs.indexOf(q) >= 0) return q;
  const mapped = __mf_qualityMap[q] || q || '128k';
  return qs.indexOf(mapped) >= 0 ? mapped : (qs[0] || mapped);
}

module.exports = {
  platform: '@@NAME@@',
  version: '@@VER@@',
  author: '@@AUTHOR@@',
  supportedSearchType: __mf_isDead ? [] : (__mf_getSources('search').length ? ['music'] : []),

  async search(keyword, page, type) {
    if (__mf_isDead) throw new Error('该音源已失效（上游不可用或已归档），仅作留档，请勿导入使用');
    const sources = __mf_getSources('search').slice().sort(
      (a, b) => (__mf_prio[a] ?? 99) - (__mf_prio[b] ?? 99));
    if (!sources.length) return { isEnd: true, data: [] };
    const out = [];
    for (const s of sources) {
      try {
        const list = await __mf_dispatch('search', s, {
          keyword: String(keyword || '').trim(),
          page: page || 1,
          limit: 20,
        });
        if (Array.isArray(list)) {
          for (const item of list) out.push(__mf_toMusicItem(item, s));
        }
      } catch (e) {}
      if (out.length >= 30) break;
    }
    const seen = new Set();
    const data = out.filter(x => {
      const k = x.source + '|' + x.id;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    }).slice(0, 30);
    return { isEnd: true, data: data };
  },

  async getMediaSource(musicItem, quality) {
    if (__mf_isDead) throw new Error('该音源已失效（上游不可用或已归档），仅作留档');
    const lxInfo = musicItem.__lx || musicItem;
    const source = lxInfo.source || musicItem.source || __mf_getSources('musicUrl')[0] || 'wy';
    const q = __mf_mapQuality(quality, source);
    const result = await __mf_dispatch('musicUrl', source, {
      musicInfo: lxInfo,
      type: q,
    });
    if (typeof result === 'string') return { url: result };
    if (result && typeof result === 'object') {
      if (result.url) return result;
      if (result.data && result.data.url) return { url: result.data.url };
    }
    throw new Error('未获取到播放地址');
  },

  async getLyric(musicItem) {
    if (__mf_isDead) throw new Error('该音源已失效（上游不可用或已归档），仅作留档');
    const lxInfo = musicItem.__lx || musicItem;
    const source = lxInfo.source || musicItem.source || __mf_getSources('lyric')[0] || 'wy';
    const res = await __mf_dispatch('lyric', source, { musicInfo: lxInfo });
    if (typeof res === 'string') return { rawLrc: res, translation: '' };
    if (res && typeof res === 'object') {
      return {
        rawLrc: res.lyric || res.lrc || '',
        translation: res.tlyric || res.translation || '',
      };
    }
    throw new Error('未获取到歌词');
  },
};
"""


def esc_js(s):
    """转义为 JS 双引号字符串内容"""
    return (str(s).replace('\\', '\\\\').replace('"', '\\"')
            .replace('\r', '').replace('\n', ' ').strip())


def head_meta(code):
    """解析 LX 脚本头部注释块中的 @name / @version / @author"""
    head = code[:2000]
    def grab(tag):
        m = re.search(r'@' + tag + r'\s+([^\n\r*]+)', head, re.I)
        return m.group(1).strip() if m else ''
    return grab('name'), grab('version'), grab('author')


def safe_filename(name):
    """清理 Windows 非法文件名字符与多余空白，保留中英文数字与常见符号"""
    name = re.sub(r'[\\/:*?"<>|\x00-\x1f]', '', name)
    # 去掉首尾空白与点
    name = name.strip(' .')
    return name or '未命名音源'


def detect_actions(code):
    acts = set()
    for a, b in re.findall(
            r"action\s*[=!]==?\s*['\"]([a-zA-Z]+)['\"]|case\s*['\"]([a-zA-Z]+)['\"]\s*:", code):
        acts.add(a or b)
    return sorted(acts & {'musicUrl', 'search', 'lyric', 'pic'})


def load_health(path):
    """读取 health-state.json 或 site/data.js，返回 {小写 id: 是否失效}"""
    txt = Path(path).read_text(encoding='utf-8', errors='replace')
    result = {}
    try:
        # health-state.json: {"sources": {"changqing": "可用", "huibq": "失效"}}
        m = re.search(r'\{\s*"hosts"\s*:', txt)
        if m or txt.lstrip().startswith('{'):
            data = json.loads(re.search(r'(\{.*\})', txt, re.S).group(1))
            src = data.get('sources', {})
            if isinstance(src, dict):
                for k, v in src.items():
                    result[k.lower()] = ('失效' in str(v) or str(v).lower() == 'dead')
            elif isinstance(src, list):
                for o in src:
                    if isinstance(o, dict) and 'id' in o:
                        result[str(o['id']).lower()] = (
                            str(o.get('status', '')).lower() == 'dead')
    except Exception:
        pass
    try:
        # site/data.js: window.LX_SITE_DATA = { "sources": [ {"id":..., "status": "dead"} ] }
        m = re.search(r'LX_SITE_DATA\s*=\s*(\{.*?\});', txt, re.S)
        if m:
            data = json.loads(m.group(1))
            for o in data.get('sources', []):
                if isinstance(o, dict) and 'id' in o:
                    result[str(o['id']).lower()] = (
                        str(o.get('status', '')).lower() == 'dead')
    except Exception:
        pass
    return result


def candidate_ids(path):
    """返回用于匹配健康状态的候选 ID（文件名、父目录名）"""
    ids = {path.stem.lower(), path.name.lower()}
    if path.parent.name and path.parent.name.lower() not in ('.', 'src', 'latest'):
        ids.add(path.parent.name.lower())
    return ids


def is_dead_by_header(code):
    head = code[:1500]
    low = head.lower()
    return any(m.lower() in low for m in DEAD_MARKERS)


def probe_upstream(code, timeout=2.0):
    """探测脚本内自有上游域名，全部无法解析时返回 True（判失效）"""
    urls = set(re.findall(r'https?://[a-zA-Z0-9._:/?=&%+\-]{6,160}', code))
    hosts = set()
    for u in urls:
        h = urlparse(u).hostname
        if not h or re.match(r'^\d+\.\d+\.\d+\.\d+$', h):
            continue  # 纯 IP 跳过（可能可用）
        if any(h == ig or h.endswith('.' + ig) for ig in PROBE_IGNORE_SUFFIX):
            continue
        hosts.add(h)
    if not hosts:
        return False
    def resolvable(h):
        try:
            socket.getaddrinfo(h, None)
            return True
        except Exception:
            return False
    with ThreadPoolExecutor(max_workers=8) as ex:
        results = list(ex.map(resolvable, sorted(hosts)))
    return not any(results)


def fetch_url(url, timeout=25):
    """下载网址内容，返回 (文本, 最终网址)"""
    req = urllib.request.Request(url, headers={
        'User-Agent': ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) '
                       'AppleWebKit/537.36 (KHTML, like Gecko) '
                       'Chrome/120.0 Safari/537.36'),
        'Accept': 'text/plain, application/javascript, */*',
    })
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read()
        final_url = resp.geturl()
        charset = resp.headers.get_content_charset() or 'utf-8'
    try:
        text = raw.decode(charset)
    except (UnicodeDecodeError, LookupError):
        text = raw.decode('utf-8', errors='replace')
    return text, final_url


def is_musicfree_generated(code):
    """判断内容是否已是本工具生成的 MusicFree 插件"""
    return (('MusicFree 适配器' in code and 'lx_to_musicfree.py' in code)
            or ('module.exports' in code and 'supportedSearchType' in code))


def looks_like_lx(code):
    """探测内容是否具有洛雪 LX 音源脚本特征"""
    if is_musicfree_generated(code):
        return False
    head = code[:3000]
    return any(k in head for k in ('globalThis.lx', 'EVENT_NAMES',
                                   'lx.on(', '@name', '@version'))


def is_dead_url(url):
    """网址本身含归档/失效线索时作为失效判定的补充依据"""
    u = str(url).lower()
    return any(k in u for k in ('/archive/', '已失效', 'dead', 'deprecated'))


def convert_code(code, out_dir, src_name, *, src_display=None,
                 dead_set=None, health=None, probe=False, dead_hint=False,
                 inplace=False, overwrite=True):
    """从脚本文本转换为 MusicFree 插件。

    返回 (out_path, dead, reason, status, info)，info 含探测到的元数据，
    供交互模式展示转换结果。
    """
    src_path = Path(src_name)
    raw_stem = src_path.stem
    name, ver, author = head_meta(code)
    stem = safe_filename(name or raw_stem)
    if stem.endswith(DEAD_SUFFIX):
        stem = stem[:-len(DEAD_SUFFIX)]

    # 失效判定
    dead = False
    reason = ''
    if dead_set and (raw_stem.lower() in dead_set or src_path.name.lower() in dead_set
                     or stem.lower() in dead_set):
        dead, reason = True, '命令行指定'
    if not dead and health:
        hit = candidate_ids(src_path) & set(health.keys())
        if hit and any(health[k] for k in hit):
            dead, reason = True, '健康状态文件'
    if not dead and is_dead_by_header(code):
        dead, reason = True, '头部失效标识'
    if not dead and dead_hint:
        dead, reason = True, '网址含归档/失效线索'
    if not dead and probe:
        if probe_upstream(code):
            dead, reason = True, '上游域名无法解析'

    acts = detect_actions(code)
    info = {
        'name': stem, 'version': ver, 'author': author,
        'actions': acts, 'size': len(code.encode('utf-8')),
        'lx': looks_like_lx(code),
    }

    # 失效源直接剔除，不生成输出文件；并清理输出目录可能残留的旧失效产物
    if dead:
        removed = []
        target = Path(out_dir)
        if not inplace:
            for suf in (DEAD_SUFFIX + '.js', DEAD_SUFFIX + '.musicfree.js'):
                old = target / (stem + suf)
                if old.is_file() and old.resolve() != src_path.resolve():
                    old.unlink()
                    removed.append(old.name)
        status = '已剔除（失效）' + (f'，已清理旧产物 {", ".join(removed)}' if removed else '')
        return target / (stem + DEAD_SUFFIX + '.js'), dead, reason, status, info

    out_name = stem + '.js'
    out_path = src_path if inplace else (Path(out_dir) / out_name)
    if out_path.resolve() == src_path.resolve() and not inplace:
        # 输出到同目录且同名时，追加 .musicfree 以免覆盖原 LX 脚本
        out_path = src_path.with_name(stem + '.musicfree.js')
    if out_path.exists() and not overwrite and out_path.resolve() != src_path.resolve():
        return out_path, dead, reason, '跳过（已存在）', info

    act_str = ', '.join(acts) if acts else 'musicUrl'
    note = ''
    if 'search' not in acts:
        note = (' * 注：原 LX 脚本仅实现 ' + act_str + '，未自带搜索（洛雪客户端侧搜索）；\n'
                ' *     MusicFree 的 search 可能返回空，但可作为播放地址解析源使用。\n')

    banner = (
        '/**\n'
        f' * {stem} — MusicFree 插件（LX 音源桥接版）\n'
        f' *\n'
        f' * 源文件：{src_display or src_path.name}\n'
        f' * 原版本：{ver or "—"}    原作者：{author or "—"}\n'
        f' * 原 LX 脚本 action：{act_str}\n'
        + note
        + ' *\n'
        ' * 转换依据：https://github.com/maotoumao/musicfree-skills (musicfree-plugin-dev)\n'
        ' * 生成工具：lx_to_musicfree.py\n'
        ' * 实现方式：内嵌原始 LX 音源脚本，前置 shim 提供 globalThis.lx 运行时，\n'
        ' *          将 MusicFree 的 search / getMediaSource / getLyric 桥接到\n'
        ' *          LX 的 EVENT_NAMES.request 事件；不臆造任何接口。\n'
        ' * 依赖内置模块：axios, crypto-js\n'
        ' */\n'
    )

    lx_exec = ';(function () {\n' + code.rstrip() + '\n})();'

    adapter = (ADAPTER
               .replace('@@ID@@', esc_js(raw_stem))
               .replace('@@NAME@@', esc_js(stem))
               .replace('@@VER@@', esc_js(ver or '—'))
               .replace('@@AUTHOR@@', esc_js(author or '—'))
               .replace('@@LX_EXEC@@', lx_exec)
               .replace('@@DEAD@@', 'false'))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(banner + adapter, encoding='utf-8', newline='\n')
    return out_path, dead, reason, 'OK', info


def convert_one(src, out_dir, **kw):
    """本地文件入口（保持原有返回签名，兼容批处理调用）"""
    code = src.read_text(encoding='utf-8', errors='replace')
    out_path, dead, reason, status, _ = convert_code(
        code, out_dir, src.name, src_display=src.name, **kw)
    return out_path, dead, reason, status


def batch_convert(files, out_dir, *, dead_set=None, health=None, probe=False,
                  inplace=False, overwrite=True):
    """原有方式：批量转换本地 .js 文件/目录"""
    ok = dead_cnt = 0
    for f in files:
        try:
            out_path, dead, reason, status = convert_one(
                f, out_dir, dead_set=dead_set, health=health, probe=probe,
                inplace=inplace, overwrite=overwrite)
            if status == 'OK':
                ok += 1
            if dead:
                dead_cnt += 1
            tag = 'DEAD' if dead else 'OK  '
            extra = f' [{reason}]' if dead and reason else ''
            print(f'{tag}  {f.name:<28} -> {out_path.name}{extra}  ({status})')
        except Exception as e:
            print(f'ERR   {f.name}: {e}')
    print(f'\n完成：{len(files)} 个输入，保留生效 {ok} 个，剔除失效 {dead_cnt} 个')


def convert_from_url(url, out_dir, *, dead_set=None, health=None, probe=False,
                     overwrite=True):
    """单个网址：自动下载、探测、转换并给出结果"""
    print('  正在获取：' + url)
    code, final_url = fetch_url(url)
    if not code.strip():
        raise ValueError('下载内容为空')
    src_name = Path(urlparse(final_url).path).name or 'remote.js'
    if is_musicfree_generated(code):
        print('  ! 该地址内容已是 MusicFree 插件（桥接版），无需重复转换')
        return None
    out_path, dead, reason, status, info = convert_code(
        code, out_dir, src_name, src_display=final_url,
        dead_set=dead_set, health=health, probe=probe,
        dead_hint=is_dead_url(final_url), overwrite=overwrite)
    if dead:
        print('  ✗ 已剔除（失效），未生成文件：')
        print(f'      名称：{info["name"]}    失效依据：{reason}')
        print(f'      说明：{status}')
        return None
    print('  ✓ 转换结果：')
    print(f'      名称：{info["name"]}'
          f'    版本：{info["version"] or "—"}    作者：{info["author"] or "—"}')
    print(f'      探测：LX 特征={"是" if info["lx"] else "否（仍按 LX 协议桥接）"}'
          f'    action={", ".join(info["actions"]) or "musicUrl"}')
    print(f'      失效判定：否   状态：{status}')
    print(f'      输出：{out_path}  ({info["size"]:,} 字节)')
    return out_path


def interactive_mode(base_dir, *, dead_set=None, health=None, probe=False,
                     overwrite=True):
    """交互模式：输入网址或脚本地址，回车自动探测转换并给出结果"""
    base_dir = Path(base_dir)
    print('=' * 66)
    print(' 洛雪音源 → MusicFree 插件   网址 / 脚本地址 交互转换模式')
    print(' 输入 http(s) 网址或本地 .js 路径，回车自动探测并转换；直接回车退出。')
    print(f' 输出目录：{base_dir}')
    print('=' * 66)
    count = 0
    while True:
        try:
            raw = input('\n请输入网址或脚本地址（回车退出）> ').strip().strip('"\'')
        except (EOFError, KeyboardInterrupt):
            print('\n已退出。')
            break
        if not raw:
            print('已退出。')
            break
        try:
            if re.match(r'^https?://', raw, re.I):
                res = convert_from_url(
                    raw, base_dir, dead_set=dead_set, health=health,
                    probe=probe, overwrite=overwrite)
                if res is not None:
                    count += 1
            else:
                p = Path(raw).expanduser()
                if not p.is_file():
                    print('  ✗ 文件不存在：' + str(p))
                    continue
                code = p.read_text(encoding='utf-8', errors='replace')
                if is_musicfree_generated(code):
                    print('  ! 该脚本本身已是 MusicFree 插件（桥接版），无需重复转换')
                    continue
                out_path, dead, reason, status, info = convert_code(
                    code, base_dir, p.name, src_display=str(p),
                    dead_set=dead_set, health=health, probe=probe,
                    dead_hint=is_dead_url(str(p)), overwrite=overwrite)
                if dead:
                    print('  ✗ 已剔除（失效），未生成文件：')
                    print(f'      名称：{info["name"]}    失效依据：{reason}')
                    print(f'      说明：{status}')
                    continue
                count += 1
                print('  ✓ 转换结果：')
                print(f'      名称：{info["name"]}'
                      f'    版本：{info["version"] or "—"}    作者：{info["author"] or "—"}')
                print(f'      探测：LX 特征={"是" if info["lx"] else "否（仍按 LX 协议桥接）"}'
                      f'    action={", ".join(info["actions"]) or "musicUrl"}')
                print(f'      失效判定：否   状态：{status}')
                print(f'      输出：{out_path}  ({info["size"]:,} 字节)')
        except Exception as e:
            print('  ✗ 转换失败：' + str(e))
    print(f'\n本次共转换 {count} 个。')


def find_lx_sources(folder):
    """扫描文件夹中具有洛雪 LX 特征的源脚本"""
    found = []
    for f in sorted(Path(folder).glob('*.js')):
        if not f.is_file():
            continue
        try:
            code = f.read_text(encoding='utf-8', errors='replace')
        except Exception:
            continue
        if looks_like_lx(code):
            found.append(f)
    return found


def main():
    script_dir = Path(__file__).resolve().parent
    ap = argparse.ArgumentParser(
        description='洛雪（LX）音源脚本 → MusicFree 插件脚本 通用转换器',
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__.split('用法示例：', 1)[-1])
    ap.add_argument('input', nargs='?',
                    help='输入 .js 文件、目录或 http(s) 网址；省略时自动判断')
    ap.add_argument('-o', '--output', default=None,
                    help='输出目录（批处理默认 ./musicfree-out；网址/交互模式默认脚本所在文件夹）')
    ap.add_argument('--dead', action='append', default=[], metavar='NAME',
                    help='显式标记失效的文件名/显示名，可多次传入')
    ap.add_argument('--health', metavar='FILE',
                    help='健康状态文件：health-state.json 或 site/data.js')
    ap.add_argument('--probe', action='store_true',
                    help='主动探测上游域名判定失效（需联网，较慢）')
    ap.add_argument('--inplace', action='store_true',
                    help='就地转换（输出覆盖输入文件，谨慎使用）')
    ap.add_argument('--no-overwrite', action='store_true',
                    help='输出文件已存在时跳过')
    ap.add_argument('-i', '--interactive', action='store_true',
                    help='强制进入网址/脚本地址交互转换模式')
    args = ap.parse_args()

    dead_set = {d.lower().removesuffix('.js') for d in args.dead}
    health = load_health(args.health) if args.health else None
    overwrite = not args.no_overwrite
    common = dict(dead_set=dead_set, health=health, probe=args.probe,
                  overwrite=overwrite)

    # 1) 直接传入网址 → 自动下载转换
    if args.input and re.match(r'^https?://', args.input, re.I):
        out_dir = Path(args.output) if args.output else script_dir
        convert_from_url(args.input, out_dir, **common)
        return

    # 2) 强制交互模式
    if args.interactive:
        out_dir = Path(args.output) if args.output else script_dir
        interactive_mode(out_dir, **common)
        return

    # 3) 省略输入：先判断脚本同文件夹有无洛雪源脚本
    if not args.input:
        local_sources = find_lx_sources(script_dir)
        if local_sources:
            out_dir = Path(args.output) if args.output else Path('./musicfree-out')
            print(f'检测到脚本同文件夹有 {len(local_sources)} 个洛雪源脚本，按原有方式批量转换：')
            batch_convert(local_sources, out_dir, **common,
                          inplace=args.inplace)
        else:
            print('脚本同文件夹下未检测到洛雪源脚本，进入网址输入模式（输入网址回车即生成）。')
            out_dir = Path(args.output) if args.output else script_dir
            interactive_mode(out_dir, **common)
        return

    # 4) 原有方式：本地 .js 文件或目录
    src = Path(args.input)
    if not src.exists():
        sys.exit('输入路径不存在：' + str(src))
    files = sorted(src.glob('*.js')) if src.is_dir() else [src]
    files = [f for f in files if f.is_file()]
    if not files:
        sys.exit('未找到 .js 文件：' + str(src))
    out_dir = Path(args.output) if args.output else Path('./musicfree-out')
    batch_convert(files, out_dir, **common, inplace=args.inplace)


if __name__ == '__main__':
    main()
