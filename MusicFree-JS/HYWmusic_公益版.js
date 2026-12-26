/**
 * HYWmusic_公益版 — MusicFree 插件（LX 音源桥接版）
 *
 * 源文件：hyw.js
 * 原版本：v1.3.2    原作者：Ryn
 * 原 LX 脚本 action：lyric, musicUrl, pic
 * 注：原 LX 脚本仅实现 lyric, musicUrl, pic，未自带搜索（洛雪客户端侧搜索）；
 *     已注入兜底搜索（wy/tx/kg 标准搜索），补齐洛雪客户端内置搜索，
 *     产出的 musicInfo 交回原 LX 脚本取址，不臆造任何上游接口。
 *
 * 转换依据：https://github.com/maotoumao/musicfree-skills (musicfree-plugin-dev)
 * 生成工具：lx_to_musicfree.py
 * 实现方式：内嵌原始 LX 音源脚本，前置 shim 提供 globalThis.lx 运行时，
 *          将 MusicFree 的 search / getMediaSource / getLyric 桥接到
 *          LX 的 EVENT_NAMES.request 事件；不臆造任何接口。
 * 依赖内置模块：axios, crypto-js
 */

// ==================== MusicFree 适配器（桥接层，由 lx_to_musicfree.py 生成） ====================
const __mf_axios = require('axios');
const __mf_CryptoJS = require('crypto-js');

// 捕获宿主注入的原生定时器（在形参遮蔽前取到），供下方包装长周期轮询使用
const __mf_nativeSetTimeout = setTimeout;
const __mf_nativeSetInterval = setInterval;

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
  // 屏蔽洛雪客户端专用的「检查更新」请求（原 LX 脚本常自带，MusicFree 下无意义且会拖住加载）
  if (/(?:version\.json|updateUrl|updateCheck|\/releases\/)/i.test(String(url))) {
    if (typeof callback === 'function') {
      callback(null, { statusCode: 404, body: {}, headers: {} });
    }
    return;
  }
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

// 自包含 Buffer 垫片（真机 Hermes 无 Node Buffer；对齐洛雪 utils.buffer 契约）
const __mf_hexChars = '0123456789abcdef';
function __mf_utf8Bytes(str) {
  const out = [];
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
      const c2 = str.charCodeAt(++i);
      const cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
      out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
  }
  return new Uint8Array(out);
}
function __mf_bytesUtf8(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i];
    if (b < 0x80) { s += String.fromCharCode(b); i++; }
    else if ((b & 0xe0) === 0xc0) { s += String.fromCharCode(((b & 0x1f) << 6) | (bytes[i + 1] & 0x3f)); i += 2; }
    else if ((b & 0xf0) === 0xe0) { s += String.fromCharCode(((b & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f)); i += 3; }
    else if (i + 3 < bytes.length) {
      const cp = ((b & 0x07) << 18) | ((bytes[i + 1] & 0x3f) << 12) | ((bytes[i + 2] & 0x3f) << 6) | (bytes[i + 3] & 0x3f);
      const u = cp - 0x10000;
      s += String.fromCharCode(0xd800 + (u >> 10), 0xdc00 + (u & 0x3ff)); i += 4;
    } else { s += String.fromCharCode(b); i++; }
  }
  return s;
}
function __mf_bufToString(bytes, format) {
  const fmt = String(format || 'utf8').toLowerCase();
  if (fmt === 'hex') {
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += __mf_hexChars[bytes[i] >> 4] + __mf_hexChars[bytes[i] & 15];
    return s;
  }
  if (fmt === 'base64') {
    let hex = '';
    for (let i = 0; i < bytes.length; i++) hex += __mf_hexChars[bytes[i] >> 4] + __mf_hexChars[bytes[i] & 15];
    return __mf_CryptoJS.enc.Base64.stringify(__mf_CryptoJS.enc.Hex.parse(hex));
  }
  return __mf_bytesUtf8(bytes);
}
function __mf_wrapBuf(bytes) {
  bytes.toString = function (format) { return __mf_bufToString(this, format); };
  return bytes;
}
function __mf_hexToBytes(h) {
  const clean = String(h).replace(/[^0-9a-fA-F]/g, '');
  const out = new Uint8Array(clean.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
  return out;
}
function __mf_bufFrom(s, enc) {
  const e = String(enc || 'utf8').toLowerCase();
  let bytes;
  if (s instanceof Uint8Array) bytes = new Uint8Array(s);
  else if (Array.isArray(s)) bytes = new Uint8Array(s);
  else if (e === 'hex') bytes = __mf_hexToBytes(s);
  else if (e === 'base64') bytes = __mf_hexToBytes(__mf_CryptoJS.enc.Base64.parse(String(s)).toString(__mf_CryptoJS.enc.Hex));
  else bytes = __mf_utf8Bytes(String(s));
  return __mf_wrapBuf(bytes);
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
    randomBytes: size => {
      let s = '';
      for (let i = 0; i < (size || 16); i++) s += __mf_FB_CHARSET[Math.floor(Math.random() * __mf_FB_CHARSET.length)];
      return s;
    },
  },
  buffer: {
    from: __mf_bufFrom,
    concat: arr => {
      const list = (arr || []).map(x => (x instanceof Uint8Array) ? x : __mf_bufFrom(String(x), 'utf8'));
      const len = list.reduce((n, b) => n + b.length, 0);
      const out = new Uint8Array(len);
      let off = 0;
      for (const b of list) { out.set(b, off); off += b.length; }
      return __mf_wrapBuf(out);
    },
    bufToString: (buf, format) => __mf_bufToString(
      buf instanceof Uint8Array ? buf : __mf_bufFrom(String(buf), 'utf8'), format),
    isBuffer: x => x instanceof Uint8Array,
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
    id: 'hyw',
    name: 'HYWmusic_公益版',
    version: 'v1.3.2',
    author: 'Ryn',
    description: '',
    homepage: '',
    updateUrl: '',
    fileName: 'hyw.js',
  },
};

;(function (setTimeout, setInterval) {
/**
 * @name HYWmusic_公益版
 * @version v1.3.2
 * @author Ryn
 * @description qq群：1094095648；965503129
 * 版本类型: 公益版脚本（免费使用）
 * @homepage https://github.com/Macrohard0001/HYWmusic_source
 * @license MIT
 * @updateUrl https://23.254.145.153/api/releases?script=HYWmusic_%E5%85%AC%E7%9B%8A%E7%89%88&scriptType=gongyi&releaseType=lx&version=v1.3.2
 *
 * 支持平台: kw、tx、kg、wy、mg、xm、ytb、bili、qs
 * 支持音质: 128k、320k、flac、flac24bit
 * 生成时间: 2026-12-10T12:16:51.769Z
 *
 * 协议参考：ikun-music-source.js + lxmusic.toside.cn/desktop/custom-source
 *   - MUSIC_QUALITY 每平台独立音质（收敛到规范标准集，高音质可直接请求由服务端解析）
 *   - actions 固定 ['musicUrl']（官方桌面/移动规范：非 local 源仅支持 musicUrl）
 *   - on handler 纯 Promise 风格：({action, source, info}) => Promise
 *   - inited 发送 status:true + sources
 *   - API_BASE 必须注入，禁止回退 localhost
 */

'use strict'

const DEV_ENABLE = false
const UPDATE_ENABLE = true

const { EVENT_NAMES, request, on, send, env, version: LX_VERSION } = globalThis.lx

// ====== 每平台独立音质（参考 ikun） ======
const MUSIC_QUALITY = JSON.parse('{"kw":["128k","320k","flac","flac24bit"],"tx":["128k","320k","flac","flac24bit"],"kg":["128k","320k","flac","flac24bit"],"wy":["128k","320k","flac","flac24bit"],"mg":["128k","320k","flac","flac24bit"],"xm":["128k","320k"],"ytb":["128k","320k"],"bili":["128k","320k"],"qs":["128k","320k","flac"]}')
const MUSIC_SOURCE = Object.keys(MUSIC_QUALITY)

// ====== 运行参数 ======
const API_BASE = 'https://23.254.145.153'
// v1.8.0: 调度服务器白名单 —— API_SERVERS[0]=主调度(API_BASE)，其余为备用；主调度网络级失败自动切换
const API_SERVERS = JSON.parse('["https://23.254.145.153","http://23.254.145.153"]')
const CARD_KEY = '6C1F-53W0-GRKI-EVFG'

// ====== 日志 ======
const log = {
  info: (...args) => { try { console.log('[HYWmusic]', ...args) } catch(e) {} },
  error: (...args) => { try { console.error('[HYWmusic ERROR]', ...args) } catch(e) {} },
  warn: (...args) => { try { console.warn('[HYWmusic WARN]', ...args) } catch(e) {} },
}

// ====== API_BASE 检查：禁止回退 localhost ======
if (!API_BASE || !/^https?:\/\//.test(API_BASE)) {
  log.error('API_BASE 未配置或格式非法: "' + API_BASE + '"，所有请求都将失败')
  log.error('请联系发行版管理员在创建发行版时设置 metadata.apiUrl')
}

// ====== HTTP 请求（严格对齐 ikun：仅 callback 风格 request） ======
const httpFetchOnce = (url, options = { method: 'GET' }) => {
  return new Promise((resolve, reject) => {
    if (!API_BASE || !/^https?:\/\//.test(API_BASE)) {
      return reject(new Error('API_BASE 未配置或格式非法'))
    }
    const headers = {
      ...(options.headers || {}),
      'User-Agent': env ? `lx-music-${env}/${LX_VERSION}` : `lx-music-request/${LX_VERSION || '1.0.0'}`,
    }
    // Node http 拒绝非 Latin1 header 值：中文卡密直传会 ERR_INVALID_CHAR（请求未发出即失败）。
    // v1.8.13: 非 ASCII 卡密以「utf8: 前缀 + encodeURIComponent」编码进头（服务端 decodeCardKeyHeader
    // 解码），纯 ASCII 卡密原样附带；query 始终携带原始卡密（URL 解码天然支持任意字符）。
    if (CARD_KEY) headers['X-Card-Key'] = /^[\x20-\x7E]*$/.test(CARD_KEY) ? CARD_KEY : 'utf8:' + encodeURIComponent(CARD_KEY)
    const reqOptions = { ...options, headers }
    if (!reqOptions.method) reqOptions.method = 'GET'
    // 兼容 LX 沙箱 request 的两种 callback 签名：
    //   2 参数: (err, resp)       — resp.body 包含响应体
    //   3 参数: (err, resp, body) — body 是独立解析的响应体（needle 风格）
    // 部分版本 resp.body 为 undefined，body 在第三个参数；两者都取以兜底
    request(url, reqOptions, (err, resp, body) => {
      if (err) return reject(err)
      const respBody = (resp && resp.body !== undefined && resp.body !== null)
        ? resp.body
        : body
      resolve({
        statusCode: resp ? resp.statusCode : undefined,
        headers: resp ? resp.headers : undefined,
        body: respBody,
      })
    })
  })
}

// ====== v1.8.0: 调度服务器故障切换 —— 仅网络级失败（请求未达/连接错误）切备用，业务错误不重试 ======
let _srvIdx = 0
const srvUrl = (u) => {
  const cur = API_SERVERS[_srvIdx % API_SERVERS.length]
  if (_srvIdx === 0 || !API_BASE || u.indexOf(API_BASE) !== 0) return u
  return cur + u.slice(API_BASE.length)
}
const httpFetch = (url, options) => {
  if (!Array.isArray(API_SERVERS) || API_SERVERS.length <= 1) return httpFetchOnce(srvUrl(url), options)
  return new Promise((resolve, reject) => {
    let tried = 0
    const attempt = () => {
      httpFetchOnce(srvUrl(url), options).then((resp) => {
        // v1.8.52: 业务级故障转移 —— 上游 5xx（节点本地资源缺失，如热票池无该歌曲）
        // 时切换备用调度重试；4xx（鉴权/参数）不切，属客户端侧问题
        const st = resp && resp.statusCode
        if (st >= 500 && tried < API_SERVERS.length - 1) {
          tried++
          _srvIdx = (_srvIdx + 1) % API_SERVERS.length
          log.warn('调度服务器返回 ' + st + '，切换到备用: ' + API_SERVERS[_srvIdx])
          attempt()
          return
        }
        resolve(resp)
      }).catch((e) => {
        tried++
        if (tried >= API_SERVERS.length) { reject(e); return }
        _srvIdx = (_srvIdx + 1) % API_SERVERS.length
        log.warn('调度服务器网络失败，切换到备用: ' + API_SERVERS[_srvIdx])
        attempt()
      })
    }
    attempt()
  })
}

// ====== 超时保护（保留但默认不使用，脚本内部调用） ======
// const withTimeout = (promise, ms) => Promise.race([
//   promise,
//   new Promise((_, reject) => setTimeout(() => reject(new Error('请求超时(' + ms + 'ms)')), ms))
// ])

// ====== v1.7.38 内置直连接口（脚本内直连取链，成功后向服务端回报统计） ======
// 与服务端内置接口同构：{name, platform, url(含{id}/{quality}占位), mode, field, weight, enabled}
// 权重加权随机排序；全部直连失败自动回退服务端聚合链路（原流程语义不变）
const EMBED_APIS = JSON.parse('[]')
const SCRIPT_TAG = 'HYWmusic_公益版@v1.3.2'

const pickEmbedApis = (source) => {
  if (!Array.isArray(EMBED_APIS) || EMBED_APIS.length === 0) return []
  const pool = EMBED_APIS.filter((a) => a && a.enabled !== false && a.platform === source
    && typeof a.url === 'string' && a.url.indexOf('http') === 0)
  const wOf = (a) => { const n = Math.round(Number(a.weight)); return Number.isFinite(n) ? Math.min(999, Math.max(0, n)) : 100 }
  const pos = pool.filter((a) => wOf(a) > 0).map((a) => ({ a, w: wOf(a) }))
  const zero = pool.filter((a) => wOf(a) <= 0)
  const out = []
  while (pos.length > 0) {
    const total = pos.reduce((s, x) => s + x.w, 0)
    let r = Math.random() * total
    let idx = pos.length - 1
    for (let i = 0; i < pos.length; i++) { r -= pos[i].w; if (r <= 0) { idx = i; break } }
    out.push(pos[idx].a)
    pos.splice(idx, 1)
  }
  return out.concat(zero)
}

const getEmbedField = (obj, path) => {
  try {
    return String(path || 'data.url').split('.').reduce((o, k) => (o == null ? o : o[k]), obj)
  } catch (e) { return null }
}

const tryEmbedApi = async (api, songId, quality, songName, singer) => {
  // v1.7.45: 代码级接口 —— 管理员自定义 buildRequest/parseResponse 注入脚本客户端直连执行
  if (api.mode === 'code' && api.code) {
    let fnsC = null
    try {
      fnsC = new Function(api.code + '\n;return { buildRequest: (typeof buildRequest === "function") ? buildRequest : null, parseResponse: (typeof parseResponse === "function") ? parseResponse : null }')()
    } catch (e) { throw new Error('代码级接口加载失败: ' + ((e && e.message) || e)) }
    if (!fnsC || !fnsC.buildRequest) throw new Error('代码级接口缺少 buildRequest')
    const ctxC = { url: api.url || '', params: null, platform: api.platform, songId: String(songId || ''), quality: String(quality || ''), songName: String(songName || ''), singer: String(singer || ''), songname: String(songName || '') }
    const reqC = fnsC.buildRequest(ctxC)
    if (!reqC || !reqC.url || !/^https?:\/\//.test(String(reqC.url))) throw new Error('代码级接口未产出合法请求')
    const respC = await httpFetch(String(reqC.url), { method: reqC.method || 'GET', headers: reqC.headers || {} })
    let jsonC = null
    try { jsonC = JSON.parse((respC && respC.body) || '{}') } catch (e) { jsonC = null }
    if (fnsC.parseResponse) {
      let outC = null
      try { outC = fnsC.parseResponse({ json: jsonC, body: respC && respC.body, statusCode: respC ? Number(respC.statusCode) : 0, headers: respC && respC.headers }) } catch (e) { throw new Error('代码级接口解析失败: ' + ((e && e.message) || e)) }
      const finalC = (outC && (outC.url || outC.musicUrl)) || (typeof outC === 'string' ? outC : '')
      if (!finalC || !/^https?:\/\//.test(String(finalC))) throw new Error('代码级接口未解析出直链')
      return String(finalC)
    }
    const stackC = [jsonC]
    while (stackC.length) {
      const curC = stackC.shift()
      if (typeof curC === 'string' && /^https?:\/\//.test(curC)) return curC
      if (curC && typeof curC === 'object') { for (const k in curC) stackC.push(curC[k]) }
    }
    throw new Error('代码级接口未找到直链')
  }
  // v1.7.38: 音质 token 映射（{q} 占位 + qualityMap；无映射时退回原音质值）
  const qToken = (api.qualityMap && api.qualityMap[String(quality || '').toLowerCase()]) || String(quality || '')
  const url = api.url
    .replace('{id}', encodeURIComponent(String(songId || '')))
    .replace('{quality}', encodeURIComponent(String(quality || '')))
    .replace(/{q}/g, encodeURIComponent(qToken))
  if (!/^https?:\/\//.test(url)) throw new Error('直连接口URL非法')
  const resp = await httpFetch(url, { method: 'GET' })
  if (api.mode === 'direct') {
    // 响应即音频流/302：取最终跳转 URL（客户端未跟随 302 时回退请求 URL 本身）
    const st = resp ? Number(resp.statusCode) : 0
    if (st === 403 || st === 404 || st === 410 || st === 451) throw new Error('直连接口拒绝(' + st + ')')
    const finalUrl = (resp && resp.url)
      || (resp && resp.headers && (resp.headers.location || resp.headers.Location))
      || url
    if (!/^https?:\/\//.test(String(finalUrl))) throw new Error('直连接口未取得直链')
    return String(finalUrl)
  }
  let body = resp && resp.body
  if (typeof body === 'string') {
    try { body = JSON.parse(body) } catch (e) { throw new Error('直连接口返回非 JSON') }
  }
  const out = getEmbedField(body, api.field)
  if (!out || !/^https?:\/\//.test(String(out))) throw new Error('直连接口无直链')
  return String(out)
}

const reportEmbedStats = (source, apiName, quality, songId, ok, errMsg) => {
  // v1.7.42 直连请求明细回报（用户指令：id,platform,quality,是否success 等）——
  // 成功与失败均回报；异步信标不等待不阻塞，任何异常静默（统计通道不影响播放）
  try {
    const q = 'v=' + encodeURIComponent(SCRIPT_TAG)
      + '&platform=' + encodeURIComponent(source)
      + '&s=' + encodeURIComponent(String(apiName || '').slice(0, 60))
      + '&q=' + encodeURIComponent(String(quality || '').slice(0, 20))
      + '&id=' + encodeURIComponent(String(songId || '').slice(0, 80))
      + '&ok=' + (ok === false ? '0' : '1')
      + (errMsg ? '&err=' + encodeURIComponent(String(errMsg).slice(0, 120)) : '')
    request(API_BASE + '/api/music/script-stats?' + q, { method: 'GET', timeout: 4000 }, () => {})
  } catch (e) {}
}

const tryEmbedApis = async (source, songId, quality, songName, singer) => {
  const apis = pickEmbedApis(source)
  for (const api of apis) {
    try {
      const out = await tryEmbedApi(api, songId, quality, songName, singer)
      log.info('内置直连命中[' + (api.name || api.platform) + '] ' + source + ' ' + quality)
      reportEmbedStats(source, api.name || api.platform, quality, songId, true)
      return out
    } catch (e) {
      // v1.7.42 失败同样回报明细（ok=0 + 错误摘要），服务端标记「直连请求」计入日志
      reportEmbedStats(source, api.name || api.platform, quality, songId, false, (e && e.message) || String(e || ''))
    }
  }
  return null
}

// ====== musicInfo 字段收集：透传完整字段 ======
const collectMusicInfoParams = (musicInfo, platform) => {
  if (!musicInfo) return {}
  const params = {}
  const songId = musicInfo.songmid || musicInfo.songId || musicInfo.id || musicInfo.hash
    || musicInfo.rid || musicInfo.musicId || musicInfo.copyrightId || musicInfo.songid || ''
  if (songId) params.songId = songId
  if (musicInfo.songmid) params.songmid = musicInfo.songmid
  if (musicInfo.hash) params.hash = musicInfo.hash

  const fields = ['albumAudioId', 'strMediaMid', 'mediaMid', 'copyrightId', 'rid', 'musicId',
    'albumId', 'albumName', 'albumMid', 'songname', 'songName', 'name', 'singer', 'singers', 'artist',
    'interval', 'duration'] // v1.7.2: 时长透传 —— 服务端真实音质核验（码率估算）依赖 interval/duration
  for (const f of fields) {
    if (musicInfo[f] !== undefined && musicInfo[f] !== null && musicInfo[f] !== '') params[f] = musicInfo[f]
    if (musicInfo.meta && musicInfo.meta[f] !== undefined && musicInfo.meta[f] !== null && musicInfo.meta[f] !== '') params[f] = musicInfo.meta[f]
  }
  params.platform = platform
  params.source = platform  // 兼容 /api/music/info（仅读 source，不读 platform）
  return params
}

// ====== 获取音乐 URL（GET + query 参数，服务端仅支持 GET） ======
const handleGetMusicUrl = async (source, musicInfo, quality) => {
  // v1.7.38: 内置直连接口优先 —— 用户设备直连取链（区域锁类接口仅用户侧可达、
  // 同时减轻服务端转发/等待压力），全部失败再走服务端聚合链路
  const embedSongId = musicInfo
    ? (musicInfo.songmid || musicInfo.songId || musicInfo.id || musicInfo.hash
      || musicInfo.rid || musicInfo.copyrightId || musicInfo.songid || '')
    : ''
  if (embedSongId && EMBED_APIS.length > 0) {
    // v1.7.45: 透传歌名/歌手 —— 代码级接口多为搜索模式（msg=songName），URL 行不受影响
    const embedSingerRaw = musicInfo && musicInfo.singer
    const embedUrl = await tryEmbedApis(source, embedSongId, quality,
      String((musicInfo && (musicInfo.name || musicInfo.songname)) || ''),
      Array.isArray(embedSingerRaw) ? embedSingerRaw.join(',') : String((embedSingerRaw || '')))
    if (embedUrl) return embedUrl
  }
  const params = collectMusicInfoParams(musicInfo, source)
  if (quality) params.quality = quality
  if (CARD_KEY) params.key = CARD_KEY

  const query = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => k + '=' + encodeURIComponent(String(v)))
    .join('&')
  const url = API_BASE + '/api/music/url' + (query ? '?' + query : '')

  const resp = await httpFetch(url, { method: 'GET' })
  let respBody = resp && resp.body
  if (typeof respBody === 'string') {
    try { respBody = JSON.parse(respBody) } catch (e) {
      throw new Error('服务端返回非 JSON 数据')
    }
  }
  if (!respBody || typeof respBody !== 'object') {
    throw new Error('空响应')
  }
  switch (respBody.code) {
    case 200:
      return respBody.url || respBody.data || respBody
    case 401:
    case 403:
      throw new Error(respBody.message || '鉴权失败')
    case 429:
      throw new Error('请求过速')
    case 500:
      throw new Error(respBody.message || '服务器错误')
    default:
      throw new Error(respBody.message || ('未知错误 code=' + respBody.code))
  }
}

// ====== 获取歌词 ======
// v1.8.12: 直链优先 —— 浏览器/客户端直连 GDStudio 歌词接口（不经本站服务器，减轻服务端压力），
// 失败再走服务端 /api/music/info 聚合链路。官方客户端因 actions=['musicUrl'] 不调用本方法
// （见 sources 构建），此处优化仅作用于声明了全 actions 的第三方分支客户端，零回归风险。
const GD_SOURCE_MAP = { wy: 'netease', tx: 'qqmusic', kw: 'kuwo', kg: 'kugou', mg: 'migu' }
const tryDirectLyric = async (source, musicInfo) => {
  const songId = musicInfo ? (musicInfo.songmid || musicInfo.songId || musicInfo.id || musicInfo.rid || musicInfo.copyrightId || musicInfo.songid || '') : ''
  const gd = GD_SOURCE_MAP[source]
  if (!songId || !gd) return null
  try {
    const url = 'https://music-api.gdstudio.xyz/api.php?types=lyric&source=' + encodeURIComponent(gd) + '&id=' + encodeURIComponent(String(songId))
    const resp = await httpFetch(url, { method: 'GET', timeout: 6000 })
    let body = resp && resp.body
    if (typeof body === 'string') { try { body = JSON.parse(body) } catch (e) { body = null } }
    if (body && typeof body.lyric === 'string' && body.lyric.trim()) {
      log.info('歌词直连命中[GD] ' + source)
      return { lyric: body.lyric, tlyric: body.tlyric || null, rlyric: body.romalrc || body.rlyric || null, lxlyric: null }
    }
  } catch (e) { /* 直连失败静默，走服务端兜底 */ }
  return null
}
const handleGetLyric = async (source, musicInfo) => {
  const direct = await tryDirectLyric(source, musicInfo)
  if (direct) return direct
  const params = collectMusicInfoParams(musicInfo, source)
  params.action = 'lyric'
  if (CARD_KEY) params.key = CARD_KEY
  try {
    const query = Object.entries(params)
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => k + '=' + encodeURIComponent(String(v)))
      .join('&')
    const url = API_BASE + '/api/music/info' + (query ? '?' + query : '')
    const resp = await httpFetch(url, { method: 'GET' })
    let respBody = resp && resp.body
    if (typeof respBody === 'string') {
      try { respBody = JSON.parse(respBody) } catch (e) { respBody = null }
    }
    if (!respBody || respBody.code !== 200) return { lyric: '', tlyric: null, rlyric: null, lxlyric: null }
    const data = respBody.data || respBody
    return {
      lyric: data.lyric || '',
      tlyric: data.tlyric || null,
      rlyric: data.rlyric || null,
      lxlyric: data.lxlyric || null,
    }
  } catch (e) {
    return { lyric: '', tlyric: null, rlyric: null, lxlyric: null }
  }
}

// ====== 获取封面 ======
// v1.8.12: 直链优先 —— 客户端直连 GDStudio 封面接口（types=pic），失败再走服务端聚合
const tryDirectPic = async (source, musicInfo) => {
  const songId = musicInfo ? (musicInfo.songmid || musicInfo.songId || musicInfo.id || musicInfo.rid || musicInfo.copyrightId || musicInfo.songid || '') : ''
  const gd = GD_SOURCE_MAP[source]
  if (!songId || !gd) return ''
  try {
    const url = 'https://music-api.gdstudio.xyz/api.php?types=pic&source=' + encodeURIComponent(gd) + '&id=' + encodeURIComponent(String(songId)) + '&size=500'
    const resp = await httpFetch(url, { method: 'GET', timeout: 6000 })
    let body = resp && resp.body
    if (typeof body === 'string') { try { body = JSON.parse(body) } catch (e) { body = null } }
    const pic = body && (body.url || body.pic)
    if (pic && /^https?:\/\//.test(String(pic))) {
      log.info('封面直连命中[GD] ' + source)
      return String(pic)
    }
  } catch (e) { /* 直连失败静默，走服务端兜底 */ }
  return ''
}
const handleGetPic = async (source, musicInfo) => {
  const direct = await tryDirectPic(source, musicInfo)
  if (direct) return direct
  const params = collectMusicInfoParams(musicInfo, source)
  params.action = 'pic'
  if (CARD_KEY) params.key = CARD_KEY
  try {
    const query = Object.entries(params)
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => k + '=' + encodeURIComponent(String(v)))
      .join('&')
    const url = API_BASE + '/api/music/info' + (query ? '?' + query : '')
    const resp = await httpFetch(url, { method: 'GET' })
    let respBody = resp && resp.body
    if (typeof respBody === 'string') {
      try { respBody = JSON.parse(respBody) } catch (e) { return '' }
    }
    if (!respBody || respBody.code !== 200) return ''
    const data = respBody.data || respBody
    return data.pic || data.url || ''
  } catch (e) { return '' }
}

// ====== on request（严格对齐 ikun：纯 Promise 风格，无 withTimeout） ======
on(EVENT_NAMES.request, ({ action, source, info }) => {
  switch (action) {
    case 'musicUrl':
      return handleGetMusicUrl(source, info.musicInfo, info.type)
    case 'lyric':
      return handleGetLyric(source, info.musicInfo)
    case 'pic':
      return handleGetPic(source, info.musicInfo)
    default:
      return Promise.reject('action not support: ' + action)
  }
})

// ====== 构建 sources（每平台独立 qualitys，参考 ikun） ======
// v1.5.16：actions 固定 ['musicUrl'] —— 官方桌面/移动规范均规定非 local 源仅支持
// musicUrl；声明 lyric/pic 会被官方客户端过滤，且可能导致严格第三方客户端初始化失败。
const musicSources = {}
MUSIC_SOURCE.forEach((item) => {
  musicSources[item] = {
    name: item,
    type: 'music',
    actions: ['musicUrl'],
    qualitys: MUSIC_QUALITY[item],
  }
})

// ====== 发送 inited（参考 ikun：status: true + openDevTools） ======
send(EVENT_NAMES.inited, {
  status: true,
  openDevTools: DEV_ENABLE,
  sources: musicSources,
})

// ====== 更新检查（v1.3.5+：inited 后异步调用，发现新版本发 updateAlert） ======
const SCRIPT_VERSION = 'v1.3.2'
const UPDATE_URL = 'https://23.254.145.153/api/releases?script=HYWmusic_%E5%85%AC%E7%9B%8A%E7%89%88&scriptType=gongyi&releaseType=lx&version=' + SCRIPT_VERSION

const parseVer = (s) => {
  const m = String(s || '').match(/\d+(?:\.\d+)+/)
  if (!m) return null
  return m[0].split('.').map((n) => parseInt(n, 10))
}

const cmpVer = (a, b) => {
  const va = parseVer(a)
  const vb = parseVer(b)
  if (!va || !vb) return 0
  const len = Math.max(va.length, vb.length)
  for (let i = 0; i < len; i++) {
    const x = va[i] || 0
    const y = vb[i] || 0
    if (x > y) return 1
    if (x < y) return -1
  }
  return 0
}

const checkUpdate = async () => {
  try {
    if (!UPDATE_ENABLE) return
    log.info('检查更新: ' + UPDATE_URL)
    // v1.4.14 修复：httpFetch resolve 的是 { statusCode, headers, body } 包装对象，
    // 旧模板误将包装对象整体 JSON.parse（等价于 parse "[object Object]"），
    // 必然抛 SyntaxError 静默 return —— 导致所有脚本更新检查永远失效、
    // 用户端永远收不到新版本提示（旧脚本用户长期滞留旧版）。
    const resp = await httpFetch(UPDATE_URL, { method: 'GET' })
    if (!resp || resp.statusCode !== 200) return
    let respBody = resp.body
    if (typeof respBody === 'string') {
      try { respBody = JSON.parse(respBody) } catch (e) { return }
    }
    if (!respBody || typeof respBody !== 'object') return
    if (respBody.code !== 200 || !respBody.data || !respBody.data.version) return
    const latestVersion = respBody.data.version
    if (cmpVer(latestVersion, SCRIPT_VERSION) > 0) {
      // 服务端返回相对路径，需补全为绝对 URL
      const absUrl = respBody.data.url && String(respBody.data.url).indexOf('http') === 0
        ? respBody.data.url
        : API_BASE + (respBody.data.url || '')
      log.info('发现新版本 ' + latestVersion + ' -> ' + absUrl)
      send(EVENT_NAMES.updateAlert, {
        log: respBody.data.updateLog || ('发现新版本 ' + latestVersion),
        updateUrl: absUrl,
      })
    } else {
      log.info('当前已是最新版本: ' + SCRIPT_VERSION)
    }
  } catch (e) {
    log.warn('更新检查失败: ' + (e && e.message))
  }
}

// 异步调用（不阻塞 inited；失败静默，不影响正常音源功能）
checkUpdate()
})(function (fn, ms) { if (typeof ms === "number" && ms >= 60000) return 0; return __mf_nativeSetTimeout(fn, ms);}, function (fn, ms) { if (typeof ms === "number" && ms >= 60000) return 0; return __mf_nativeSetInterval(fn, ms);});

// ==================== MusicFree 协议映射 ====================
const __mf_isDead = false;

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

// ==================== 兜底搜索（补齐洛雪客户端内置搜索） ====================
// 洛雪（LX Music）把搜索放在客户端内置实现，latest.js 音源脚本多数只声明
// musicUrl/lyric/pic，不处理 search action。若 LX 脚本自身 search 无结果，
// 此处复刻洛雪客户端三平台标准搜索（wy/tx/kg），产出符合 LX 契约的 musicInfo
// （含 id/songmid/hash/meta），交给原 LX 脚本的 musicUrl handler 取址。
const __mf_fbUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const __mf_fbTimeout = 8000;
const __mf_FB_MODULUS = '00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312ecbda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b424d813cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7';
const __mf_FB_CHARSET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

function __mf_fbAes(text, key) {
  return __mf_CryptoJS.AES.encrypt(text, __mf_CryptoJS.enc.Utf8.parse(key), {
    iv: __mf_CryptoJS.enc.Utf8.parse('0102030405060708'),
    mode: __mf_CryptoJS.mode.CBC,
    padding: __mf_CryptoJS.pad.Pkcs7,
  }).toString();
}
function __mf_fbRsa(text) {
  const rev = text.split('').reverse().join('');
  const hex = __mf_CryptoJS.enc.Utf8.parse(rev).toString(__mf_CryptoJS.enc.Hex);
  const n = BigInt('0x' + __mf_FB_MODULUS);
  const e = BigInt('0x010001');
  let m = BigInt('0x' + hex), r = BigInt(1);
  while (e > BigInt(0)) {
    if (e & BigInt(1)) r = (r * m) % n;
    m = (m * m) % n;
    e >>= BigInt(1);
  }
  return r.toString(16).padStart(256, '0');
}
function __mf_fbWeapi(payload) {
  let sk = '';
  for (let i = 0; i < 16; i++) sk += __mf_FB_CHARSET[Math.floor(Math.random() * __mf_FB_CHARSET.length)];
  const params = __mf_fbAes(__mf_fbAes(JSON.stringify(payload), '0CoJUm6Qyw8W8jud'), sk);
  return 'params=' + encodeURIComponent(params) + '&encSecKey=' + encodeURIComponent(__mf_fbRsa(sk));
}

// 统一产出 LX 契约 musicInfo（供 __mf_toMusicItem 与 LX musicUrl handler 共用）
function __mf_fbLxItem(source, id, name, singer, albumName, interval, picture, extraMeta) {
  const meta = {};
  meta[source] = Object.assign({ id: String(id) }, extraMeta || {});
  if (source === 'tx') meta.qq = Object.assign({ mid: String(id) }, extraMeta || {});
  if (source === 'wy') meta.wy.songid = String(id);
  meta.picture = picture || '';
  const item = {
    id: String(id), name: name || '', singer: singer || '',
    albumName: albumName || '', album: albumName || '',
    interval: interval || 0, source: source, meta: meta,
  };
  if (source === 'tx') item.songmid = String(id);
  if (source === 'kg') item.hash = String(id);
  return item;
}

const __mf_fbSearchers = {
  wy: async function (keyword, page, limit) {
    const form = __mf_fbWeapi({
      s: keyword, type: 1, limit: limit, offset: (page - 1) * limit,
      total: true, csrf_token: '',
    });
    const res = await __mf_axios.post('https://music.163.com/weapi/search/get', form, {
      headers: {
        'User-Agent': __mf_fbUA,
        'Content-Type': 'application/x-www-form-urlencoded',
        Referer: 'https://music.163.com/',
        Cookie: 'os=pc; appver=8.9.75',
      },
      timeout: __mf_fbTimeout, validateStatus: () => true,
    });
    const json = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
    const songs = (json.result && json.result.songs) || [];
    return songs.map(o => {
      if (!o || !o.id) return null;
      const ar = o.ar || o.artists || [];
      const al = o.al || o.album || {};
      const dt = o.dt || o.duration || 0;
      return __mf_fbLxItem('wy', o.id, o.name,
        ar.map(a => a.name).join(' / '), al.name || '',
        dt > 0 ? Math.round(dt / 1000) : 0, al.picUrl || '');
    }).filter(Boolean);
  },
  tx: async function (keyword, page, limit) {
    const res = await __mf_axios.get('https://c.y.qq.com/soso/fcgi-bin/client_search_cp', {
      params: { w: keyword, format: 'json', p: page || 1, n: limit },
      headers: { 'User-Agent': __mf_fbUA, Referer: 'https://y.qq.com/' },
      timeout: __mf_fbTimeout, validateStatus: () => true,
    });
    const json = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
    const list = (json.data && json.data.song && json.data.song.list) || [];
    return list.map(o => {
      const mid = o.songmid;
      if (!mid) return null;
      const singers = Array.isArray(o.singer) ? o.singer.map(s => s.name).join(' / ') : (o.singer || '');
      const pic = o.albummid
        ? 'https://y.gtimg.cn/music/photo_new/T002R500x500M000' + o.albummid + '.jpg' : '';
      return __mf_fbLxItem('tx', mid, o.songname, singers, o.albumname || '',
        o.interval || 0, pic, { songmid: mid, mid: mid, songid: String(o.songid || '') });
    }).filter(Boolean);
  },
  kg: async function (keyword, page, limit) {
    const res = await __mf_axios.get('https://songsearch.kugou.com/song_search_v2', {
      params: { keyword: keyword, page: page || 1, pagesize: limit, format: 'json' },
      headers: { 'User-Agent': __mf_fbUA, Referer: 'https://www.kugou.com/' },
      timeout: __mf_fbTimeout, validateStatus: () => true,
    });
    const json = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
    const list = (json.data && json.data.lists) || [];
    return list.map(o => {
      const hash = o.FileHash || o.HQFileHash || o.SQFileHash;
      if (!hash) return null;
      const pic = o.AlbumID
        ? 'https://pubsongscdn.kugou.com/v2/get_other_list_file/' + o.AlbumID : '';
      return __mf_fbLxItem('kg', hash, o.SongName || o.OriSongName || '',
        o.SingerName || '', o.AlbumName || '', o.Duration > 0 ? o.Duration : 0,
        pic, { hash: hash, album_id: o.AlbumID || '' });
    }).filter(Boolean);
  },
};

async function __mf_fallbackSearch(keyword, page, sources) {
  const plats = (sources && sources.length ? sources : ['wy', 'tx', 'kg'])
    .filter(s => !!__mf_fbSearchers[s]);
  const out = [];
  await Promise.all(plats.map(async s => {
    try {
      const list = await __mf_fbSearchers[s](keyword, page || 1, 20);
      for (const item of list || []) out.push(__mf_toMusicItem(item, s));
    } catch (e) {}
  }));
  return out;
}

module.exports = {
  platform: 'HYWmusic_公益版',
  version: 'v1.3.2',
  author: 'Ryn',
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
    // 原生 LX search 无结果 → 启用兜底搜索（补齐洛雪客户端内置搜索）
    if (!out.length) {
      try {
        const fb = await __mf_fallbackSearch(
          String(keyword || '').trim(), page || 1, sources);
        for (const item of fb) out.push(item);
      } catch (e) {}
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
