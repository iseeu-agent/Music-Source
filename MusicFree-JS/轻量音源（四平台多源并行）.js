/**
 * 轻量音源（四平台多源并行） — MusicFree 插件（LX 音源桥接版）
 *
 * 源文件：qingliang.js
 * 原版本：2.1.0    原作者：本地定制
 * 原 LX 脚本 action：musicUrl
 * 注：原 LX 脚本仅实现 musicUrl，未自带搜索（洛雪客户端侧搜索）；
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
    id: 'qingliang',
    name: '轻量音源（四平台多源并行）',
    version: '2.1.0',
    author: '本地定制',
    description: '',
    homepage: '',
    updateUrl: '',
    fileName: 'qingliang.js',
  },
};

;(function (setTimeout, setInterval) {
/**
 * @name 轻量音源（四平台多源并行）
 * @description QQ/网易/酷狗/酷我多线路并发取链，谁先通过音频头校验用谁；含超时取消与冷却。
 * @version 2.1.0
 * @author 本地定制
 * @license MIT
 */
(function () {
  'use strict';
  var lx = globalThis.lx;
  if (!lx || !lx.request || !lx.on || !lx.send) throw new Error('播放器未提供 LX 音源接口');

  // 当前默认只显示 QQ/网易，并关闭跨平台换歌。
  // 需要旧版的五平台同曲兜底时，可将下面两项分别改为 false / true。
  var DEFAULTS = {
    focusQQWY: false,
    allowSameSongFallback: true,
    requestTimeoutMs: 3000,
    headTimeoutMs: 1500,
    totalTimeoutMs: 6000,
    hedgeDelayMs: 0,
    cooldownMs: 45000,
    cacheTtlMs: 75000,
    cacheRecheckMs: 20000,
    maxCacheEntries: 96,
    maxHttpRequests: 5,
    maxResolverJobs: 3,
    disabledProviders: [],
    // wy-ffapi 与 wy-bileizhen 已适配，但本次有超时样本，默认不排入队列。
    extraProviders: ['qq-lzm', 'wy-yutang', 'wy-kangqi', 'wy-qjqq', 'wy-lzm']
  };
  // 可选的宿主配置，仅覆盖已知键；不使用浏览器或 Node API。
  var CONFIG = Object.assign({}, DEFAULTS);
  var override = globalThis.__QINGLIU_CONFIG__;
  if (override) Object.keys(DEFAULTS).forEach(function (key) {
    if (override[key] !== undefined) CONFIG[key] = override[key];
  });

  var UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36';
  var aliases = { qq: 'tx', tencent: 'tx', netease: 'wy', kuwo: 'kw', kugou: 'kg', migu: 'mg' };
  var names = { tx: 'QQ音乐', wy: '网易云音乐', kw: '酷我音乐', kg: '酷狗音乐', mg: '咪咕音乐' };
  var cache = new Map(), pending = new Map(), health = new Map();
  var httpActive = 0, httpQueue = [], gdTimes = [];

  function fail(message, kind) {
    var error = new Error(message);
    error.kind = kind || 'network';
    return error;
  }
  function first(info, fields) {
    for (var i = 0; i < fields.length; i++) {
      var value = info[fields[i]];
      if ((typeof value === 'string' || typeof value === 'number') && String(value).trim()) return String(value).trim();
      if (info.meta) {
        value = info.meta[fields[i]];
        if ((typeof value === 'string' || typeof value === 'number') && String(value).trim()) return String(value).trim();
      }
    }
    return '';
  }
  function getId(source, info) {
    var fields = source === 'kg' ? ['hash', 'songmid', 'id'] :
      source === 'mg' ? ['copyrightId', 'songmid', 'id'] :
      source === 'kw' ? ['rid', 'songmid', 'id', 'hash'] : ['songmid', 'mid', 'id', 'hash'];
    return first(info, fields).replace(source === 'kw' ? /^MUSIC_/ : /$^/, '');
  }
  function duration(info) {
    var value = info.interval || info.duration || info.DURATION || 0;
    if (typeof value === 'string' && value.indexOf(':') >= 0) {
      return value.split(':').reduce(function (a, b) { return a * 60 + Number(b); }, 0) || 0;
    }
    value = Number(value) || 0;
    return value > 10000 ? value / 1000 : value;
  }
  function normalized(value) {
    return String(value || '').toLowerCase().replace(/&nbsp;/gi, '').replace(/（/g, '(').replace(/）/g, ')').replace(/\s+/g, '');
  }
  function singerKey(value) {
    return String(value || '').split(/\s*[、/&＆;,，]\s*/).map(normalized).filter(Boolean).sort().join('|');
  }
  function query(values) {
    return Object.keys(values).map(function (key) { return encodeURIComponent(key) + '=' + encodeURIComponent(values[key]); }).join('&');
  }
  function json(value) {
    if (typeof value === 'string') {
      try { return JSON.parse(value); } catch (_) { throw fail('接口未返回 JSON', 'business'); }
    }
    return value;
  }
  function searchJson(text) {
    if (typeof text !== 'string') return text;
    try { return JSON.parse(text); } catch (_) {}
    // 旧搜索 API 使用单引号字符串；逐字符转义为 JSON，绝不 eval。
    var out = '', i = 0;
    while (i < text.length) {
      var ch = text[i++];
      if (ch === "'" || ch === '"') {
        var quote = ch, value = '', closed = false;
        while (i < text.length) {
          ch = text[i++];
          if (ch === quote) { closed = true; break; }
          if (ch !== '\\') { value += ch; continue; }
          ch = text[i++];
          var simple = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '\\': '\\', "'": "'", '"': '"', '/': '/' };
          if (Object.prototype.hasOwnProperty.call(simple, ch)) value += simple[ch];
          else if ((ch === 'u' && /^[0-9a-f]{4}$/i.test(text.slice(i, i + 4))) || (ch === 'x' && /^[0-9a-f]{2}$/i.test(text.slice(i, i + 2)))) {
            var length = ch === 'u' ? 4 : 2;
            value += String.fromCharCode(parseInt(text.slice(i, i + length), 16));
            i += length;
          } else value += '\\' + ch;
        }
        if (!closed) throw fail('备用搜索返回不完整', 'business');
        out += JSON.stringify(value);
      } else if (/[A-Za-z_]/.test(ch)) {
        var word = ch;
        while (i < text.length && /[A-Za-z_]/.test(text[i])) word += text[i++];
        out += ({ True: 'true', False: 'false', None: 'null' })[word] || word;
      } else out += ch;
    }
    try { return JSON.parse(out); } catch (_) { throw fail('备用搜索格式无法解析', 'business'); }
  }
  function urlFrom(data) {
    data = json(data);
    if (!data || typeof data !== 'object') throw fail('接口返回空数据', 'business');
    if (data.code === 429 || data.code === 401 || data.code === 403 || data.code === 'APP_UPGRADE_REQUIRED') {
      throw fail('接口限流或需要授权', 'limited');
    }
    var url = data.url || (data.data && data.data.url);
    if (typeof url !== 'string' || !/^https?:\/\/[^\s]+$/i.test(url.trim())) throw fail('该接口无可用歌曲', 'business');
    return url.trim();
  }
  function makeContext() {
    var listeners = [];
    return {
      stopped: false,
      deadline: Date.now() + CONFIG.totalTimeoutMs,
      add: function (fn) { listeners.push(fn); return fn; },
      remove: function (fn) { var i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); },
      stop: function () {
        if (this.stopped) return;
        this.stopped = true;
        listeners.slice().forEach(function (fn) { fn(); });
        listeners = [];
      }
    };
  }
  function drain() {
    while (httpActive < CONFIG.maxHttpRequests && httpQueue.length) {
      var item = httpQueue.shift();
      if (!item.done()) item.start();
    }
  }
  function http(ctx, url, options, timeout) {
    return new Promise(function (resolve, reject) {
      var settled = false, started = false, abort = null;
      var remaining = ctx.deadline - Date.now();
      var wanted = timeout || CONFIG.requestTimeoutMs;
      var wait = Math.min(wanted, remaining);
      var deadlineLimited = remaining <= wanted;
      var timer;
      function finish(error, response, cancel) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ctx.remove(onCancel);
        if (cancel && typeof abort === 'function') { try { abort(); } catch (_) {} }
        if (started) httpActive--;
        if (error) reject(error); else resolve(response);
        drain();
      }
      function onCancel() { finish(fail('请求已取消', 'cancel'), null, true); }
      var item = {
        done: function () { return settled || ctx.stopped; },
        start: function () {
          started = true;
          httpActive++;
          try {
            abort = lx.request(url, Object.assign({ method: 'GET', headers: { 'User-Agent': UA }, timeout: wait }, options || {}), function (error, response, body) {
              if (error) return finish(fail('网络请求失败', 'network'));
              response = response || {};
              if (response.body === undefined) response.body = body;
              if (Number(response.statusCode) === 429) return finish(fail('接口限流', 'limited'));
              if (Number(response.statusCode) >= 400) return finish(fail('HTTP ' + response.statusCode, Number(response.statusCode) >= 500 ? 'network' : 'business'));
              finish(null, response);
            });
          } catch (_) { finish(fail('宿主请求异常', 'network')); }
          // 兼容同步 callback 以及宿主随后才返回取消句柄的情况。
          if (settled && ctx.stopped && typeof abort === 'function') { try { abort(); } catch (_) {} }
        }
      };
      if (ctx.stopped || wait <= 0) return reject(fail('总等待时间已用完', 'cancel'));
      ctx.add(onCancel);
      timer = setTimeout(function () {
        if (deadlineLimited) ctx.stop();
        else finish(fail('接口超时', started ? 'network' : 'cancel'), null, true);
      }, wait);
      httpQueue.push(item);
      drain();
    });
  }
  function header(headers, name) {
    headers = headers || {};
    var keys = Object.keys(headers);
    for (var i = 0; i < keys.length; i++) if (keys[i].toLowerCase() === name) return String(headers[keys[i]]);
    return '';
  }
  function verify(ctx, url, info) {
    return http(ctx, url, { method: 'HEAD', headers: { 'User-Agent': UA } }, CONFIG.headTimeoutMs).then(function (response) {
      if (![200, 206].includes(Number(response.statusCode))) throw fail('音频链接状态异常', 'media');
      var type = header(response.headers, 'content-type').toLowerCase();
      if (!/audio|octet-stream|application\/ogg/.test(type) || /html|json|text\//.test(type)) throw fail('返回的不是音频', 'media');
      var size = Number(header(response.headers, 'content-length')) || 0;
      var seconds = duration(info);
      // 阻止错误提示音及明显短于目标曲目的试听片段；这不是完整音轨/编码校验。
      var minimum = Math.max(128000, seconds * 3000);
      if (size > 0 && size < minimum) throw fail('返回的是短片段或提示音', 'media');
      return url;
    }).catch(function (error) {
      if (error.kind === 'business' && /HTTP 40[13]/.test(error.message)) error.kind = 'media';
      throw error;
    });
  }
  function post(ctx, url, body) {
    return http(ctx, url, { method: 'POST', headers: { 'User-Agent': 'lx-music-mobile/2.0.0', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(function (r) { return urlFrom(r.body); });
  }
  function wwwweb(ctx, source, info, quality) {
    return post(ctx, 'https://c.wwwweb.top/music/url', { source: source, musicId: getId(source, info), quality: quality });
  }
  function qqResolve(ctx, info) {
    return http(ctx, 'https://api.xunhuisi.store/API/QQMusic/Song.php?' + query({ mid: getId('tx', info), type: 'json' })).then(function (r) {
      var data = json(r.body);
      if (!data || Number(data.code) !== 200 || typeof data.music_url !== 'string') throw fail('QQ 专用接口没有可播音频', 'business');
      var url = data.music_url.trim();
      if (!/^https?:\/\/[^\s]+$/i.test(url)) throw fail('QQ 音频地址无效', 'business');
      return url;
    });
  }
  function pathValue(data, path) {
    var keys = path.split('.');
    for (var i = 0; i < keys.length; i++) {
      if (data === null || data === undefined) return undefined;
      data = data[keys[i]];
    }
    return data;
  }
  function apiUrl(response, paths) {
    var data = json(response.body);
    if (!data || typeof data !== 'object') throw fail('备用接口无歌曲数据', 'business');
    var code = data.code === undefined ? data.status : data.code;
    if ([401, 403, 429].indexOf(Number(code)) >= 0) throw fail('备用接口需要授权或被限流', 'limited');
    for (var i = 0; i < paths.length; i++) {
      var value = pathValue(data, paths[i]);
      if (typeof value === 'string' && /^https?:\/\/[^\s]+$/i.test(value.trim())) return value.trim();
    }
    throw fail('备用接口没有音频地址', 'business');
  }
  function formRequest(ctx, url, values, referer) {
    var headers = { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' };
    if (referer) headers.Referer = referer;
    return http(ctx, url, { method: 'POST', headers: headers, body: query(values) });
  }
  // 不使用共享账号卡密；每个接口只读取明确的音频字段。
  var EXTRA = {
    'qq-lzm': { source: 'tx', qualities: ['128k', '320k'], run: function (ctx, info) {
      return formRequest(ctx, 'https://music.lzmhhh.com/api/music/url', { id: getId('tx', info), type: 'qq' }, 'https://music.lzmhhh.com/').then(function (r) { return apiUrl(r, ['data', 'data.url']); });
    } },
    'wy-yutang': { source: 'wy', qualities: ['128k', '320k', 'flac'], run: function (ctx, info, quality) {
      return http(ctx, 'https://api.yutangxiaowu.cn/api/music/Song_V1?' + query({ url: getId('wy', info), level: level(quality), type: 'json' })).then(function (r) { return apiUrl(r, ['url', 'data.url']); });
    } },
    'wy-kangqi': { source: 'wy', qualities: ['128k', '320k', 'flac'], run: function (ctx, info, quality) {
      return formRequest(ctx, 'https://ncm.kangqiovo.com/Song_V1', { url: getId('wy', info), level: level(quality), type: 'json' }, 'https://ncm.kangqiovo.com/').then(function (r) { return apiUrl(r, ['data.url', 'url']); });
    } },
    'wy-qjqq': { source: 'wy', qualities: ['128k', '320k', 'flac'], run: function (ctx, info, quality) {
      return formRequest(ctx, 'https://metings.qjqq.cn/Song_V1', { url: getId('wy', info), level: level(quality), type: 'json' }).then(function (r) { return apiUrl(r, ['data.url', 'url']); });
    } },
    'wy-ffapi': { source: 'wy', qualities: ['128k', '320k', 'flac'], run: function (ctx, info, quality) {
      return http(ctx, 'https://ffapi.cn/int/v1/netease_url?' + query({ id: getId('wy', info), quality: level(quality) })).then(function (r) { return apiUrl(r, ['url', 'data.url']); });
    } },
    'wy-bileizhen': { source: 'wy', qualities: ['128k', '320k', 'flac'], run: function (ctx, info, quality) {
      // 这是音频流型接口；直接交给统一 HEAD 校验，不能先下载整首再当 JSON 解析。
      return Promise.resolve('https://api.bileizhen.top/api/netease?' + query({ id: getId('wy', info), level: level(quality) }));
    } },
    'wy-lzm': { source: 'wy', qualities: ['320k'], run: function (ctx, info) {
      // 该接口固定返回其服务端音质，不把它当作 FLAC 或低码率专线。
      return formRequest(ctx, 'https://music.lzmhhh.com/api/music/url', { id: getId('wy', info), type: 'wy' }, 'https://music.lzmhhh.com/').then(function (r) { return apiUrl(r, ['data', 'data.url']); });
    } }
  };
  function level(quality) { return { '128k': 'standard', '320k': 'exhigh', flac: 'lossless' }[quality]; }

  // ==== 酷狗（kg）直连通道 ====
  function kugouMobile(ctx, info) {
    var hash = getId('kg', info);
    if (!hash) return Promise.reject(fail('酷狗歌曲缺少 hash', 'business'));
    return http(ctx, 'https://m.kugou.com/app/i/getSongInfo.php?' + query({ cmd: 'playInfo', hash: hash }), {
      headers: { 'User-Agent': UA, 'Referer': 'https://m.kugou.com/' }
    }).then(function (r) {
      var data = json(r.body);
      var url = data && (data.url || (data.data && data.data.url));
      if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw fail('酷狗 playInfo 没有返回播放地址', 'business');
      return url;
    });
  }
  function kugouWebApi(ctx, info) {
    var hash = getId('kg', info);
    if (!hash) return Promise.reject(fail('酷狗歌曲缺少 hash', 'business'));
    var mid = ''; for (var i = 0; i < 32; i++) mid += '0123456789abcdef'[Math.floor(Math.random() * 16)];
    var dfid = '1' + Math.random().toString(16).slice(2, 10) + '9';
    var albumId = first(info, ['albumId', 'album_id', 'albumid']);
    return http(ctx, 'https://wwwapi.kugou.com/yy/index.php?' + query({ r: 'play/getdata', hash: hash, album_id: albumId, dfid: dfid, mid: mid, platid: '4' }), {
      headers: { 'User-Agent': UA, 'Referer': 'https://www.kugou.com/', 'Cookie': 'kg_mid=' + mid + '; kg_dfid=' + dfid + ';' }
    }).then(function (r) {
      var data = json(r.body);
      var url = data && data.data && (data.data.play_url || data.data.play_backup_url);
      if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw fail('酷狗接口没有返回播放地址', 'business');
      return url;
    });
  }
  function kuwoDirect(ctx, info, quality) {
    var br = { '128k': '128kmp3', '320k': '320kmp3', flac: '2000kflac' }[quality];
    return http(ctx, 'http://nmobi.kuwo.cn/mobi.s?' + query({ f: 'web', user: 0, source: 'kwplayerhd_ar_1.1.4.5_tianbao_T1A_qirui.apk', type: 'convert_url_with_sign', rid: getId('kw', info), br: br })).then(function (r) { return urlFrom(r.body); });
  }
  function gd(ctx, info, quality) {
    var now = Date.now();
    gdTimes = gdTimes.filter(function (t) { return now - t < 300000; });
    if (gdTimes.length >= 40) return Promise.reject(fail('GD 公共接口暂缓请求', 'limited'));
    gdTimes.push(now);
    return http(ctx, 'https://music-api.gdstudio.xyz/api.php?' + query({ types: 'url', source: 'netease', id: getId('wy', info), br: { '128k': 128, '320k': 320, flac: 740 }[quality] })).then(function (r) { return urlFrom(r.body); });
  }
  function sameSong(info, candidate) {
    var title = normalized(info.name || info.songname || info.songName);
    var artist = singerKey(info.singer || info.artist);
    // 使用 SONGNAME 保留伴奏/现场/片段标记，不能只看接口的通用 NAME 字段。
    if (!title || !artist || title !== normalized(candidate.SONGNAME || candidate.NAME) || artist !== singerKey(candidate.ARTIST)) return false;
    var targetDuration = duration(info), candidateDuration = duration(candidate);
    if (targetDuration && candidateDuration && Math.abs(targetDuration - candidateDuration) > 4) return false;
    var album = normalized(info.albumName || info.album);
    var candidateAlbum = normalized(candidate.ALBUM);
    if (album && candidateAlbum && album !== candidateAlbum) return false;
    // 没有时长可交叉核对时，必须有相同专辑。
    if (!(targetDuration && candidateDuration) && !(album && candidateAlbum && album === candidateAlbum)) return false;
    return true;
  }
  function matchKuwo(ctx, info) {
    var title = info.name || info.songname || info.songName;
    var artist = info.singer || info.artist;
    if (!title || !artist) return Promise.reject(fail('缺少歌名或歌手，未启用同曲换源', 'business'));
    return http(ctx, 'https://search.kuwo.cn/r.s?' + query({ all: title + ' ' + artist, ft: 'music', itemset: 'web_2013', client: 'kt', pn: 0, rn: 8, rformat: 'json', encoding: 'utf8' })).then(function (r) {
      var data = searchJson(r.body);
      var candidates = data && data.abslist || [];
      var found = candidates.filter(function (item) { return sameSong(info, item); })[0];
      if (!found) throw fail('没有找到歌名、歌手和版本一致的备用歌曲', 'business');
      return Object.assign({}, info, { rid: String(found.MUSICRID).replace(/^MUSIC_/, ''), hash: '', songmid: '', id: '' });
    });
  }
  function state(key) {
    if (!health.has(key)) health.set(key, { failures: 0, until: 0 });
    return health.get(key);
  }
  function note(key, error) {
    var s = state(key);
    if (!error) { s.failures = 0; s.until = 0; return; }
    if (error.kind === 'cancel' || error.kind === 'business') return;
    s.failures++;
    if (error.kind === 'limited' || s.failures >= 2) s.until = Date.now() + CONFIG.cooldownMs;
  }
  function jobs(ctx, source, info, quality) {
    var result = [], gdAdded = false;
    function add(key, run) {
      var disabled = Array.isArray(CONFIG.disabledProviders) && CONFIG.disabledProviders.some(function (id) { return key === id || key.indexOf(id + ':') === 0; });
      if (disabled) return;
      if (state(key).until <= Date.now()) result.push({ key: key, run: run });
    }
    if (source === 'tx' && quality === '128k') add('qq-dedicated', function () { return qqResolve(ctx, info); });
    if (source !== 'mg' && source !== 'tx') add('wwwweb:' + source + ':' + quality, function () { return wwwweb(ctx, source, info, quality); });
    // 快速候选排在旧的公共备用之前。这里只是候选队列，不会同时请求全部接口。
    (Array.isArray(CONFIG.extraProviders) ? CONFIG.extraProviders : []).forEach(function (id) {
      var provider = EXTRA[id];
      if (provider && provider.source === source && provider.qualities.indexOf(quality) >= 0) {
        add(id + ':' + quality, function () { return provider.run(ctx, info, quality); });
        if (source === 'wy' && !gdAdded) {
          add('gd:' + quality, function () { return gd(ctx, info, quality); });
          gdAdded = true;
        }
      }
    });
    if (source === 'tx') add('wwwweb:' + source + ':' + quality, function () { return wwwweb(ctx, source, info, quality); });
    if (source === 'kw') add('kuwo-direct:' + quality, function () { return kuwoDirect(ctx, info, quality); });
    if (source === 'kg') {
      add('kg-mobile:' + quality, function () { return kugouMobile(ctx, info); });
      add('kg-webapi:' + quality, function () { return kugouWebApi(ctx, info); });
    }
    if (source === 'wy') {
      if (!gdAdded) add('gd:' + quality, function () { return gd(ctx, info, quality); });
      if (quality === '128k') add('netease-free', function () { return Promise.resolve('https://music.163.com/song/media/outer/url?id=' + encodeURIComponent(getId('wy', info)) + '.mp3'); });
    }
    if (source !== 'kw' && CONFIG.allowSameSongFallback) {
      var match;
      function matched() { if (!match) match = matchKuwo(ctx, info); return match; }
      add('same-song:wwwweb:' + quality, function () { return matched().then(function (candidate) { return wwwweb(ctx, 'kw', candidate, quality); }); });
      add('same-song:kuwo-direct:' + quality, function () { return matched().then(function (candidate) { return kuwoDirect(ctx, candidate, quality); }); });
    }
    return result;
  }
  function race(ctx, candidates, info) {
    return new Promise(function (resolve, reject) {
      var count = candidates.length, complete = false, errors = [], timers = [];
      var next = 0, active = 0, hedged = false;
      if (!count) return reject(fail('没有可用候选：接口已停用或冷却中', 'business'));
      function finish(error, url) {
        if (complete) return;
        complete = true;
        timers.forEach(clearTimeout);
        ctx.stop();
        if (error) reject(error); else resolve(url);
      }
      timers.push(setTimeout(function () { finish(fail('取链超过 ' + (CONFIG.totalTimeoutMs / 1000) + ' 秒，已停止等待')); }, Math.max(1, ctx.deadline - Date.now())));
      function pump() {
        if (complete) return;
        var limit = hedged ? Math.max(1, Math.min(2, CONFIG.maxResolverJobs)) : 1;
        while (active < limit && next < candidates.length) launch(candidates[next++]);
      }
      function launch(candidate) {
          if (complete) return;
          active++;
          Promise.resolve().then(candidate.run).then(function (url) { return verify(ctx, url, info); }).then(function (url) {
            if (complete) return;
            note(candidate.key, null);
            finish(null, url);
          }, function (error) {
            if (complete) return;
            if (ctx.stopped) return finish(fail('取链超过 ' + (CONFIG.totalTimeoutMs / 1000) + ' 秒，已停止等待'));
            active--;
            note(candidate.key, error);
            errors.push(candidate.key + ': ' + error.message);
            if (--count === 0) finish(fail('当前歌曲未找到可播链接：' + errors.join('；'), 'business'));
            else pump();
          });
      }
      // 解析任务包括取链和 HEAD 校验。最多两条任务占位，避免大量 API 请求把已拿到的音频校验堵在队尾。
      timers.push(setTimeout(function () { hedged = true; pump(); }, CONFIG.hedgeDelayMs));
      pump();
    });
  }
  function store(key, url) {
    cache.delete(key);
    cache.set(key, { url: url, at: Date.now() });
    while (cache.size > CONFIG.maxCacheEntries) cache.delete(cache.keys().next().value);
  }
  function resolveMusic(source, info, quality) {
    source = aliases[source] || source;
    if (!names[source] || (CONFIG.focusQQWY && source !== 'tx' && source !== 'wy')) return Promise.reject(fail('本版重点支持 QQ 和网易云', 'business'));
    if (['128k', '320k', 'flac'].indexOf(quality) < 0) return Promise.reject(fail('请使用标准、320k 或 FLAC 音质', 'business'));
    var id = getId(source, info);
    if (!id) return Promise.reject(fail('歌曲缺少平台 ID，请重新搜索', 'business'));
    var key = [source, id, quality, info.name || '', info.singer || ''].join('|');
    if (pending.has(key)) return pending.get(key);
    var ctx = makeContext(), cached = cache.get(key);
    var work, fresh = false;
    if (cached && Date.now() - cached.at < CONFIG.cacheTtlMs) {
      work = Date.now() - cached.at < CONFIG.cacheRecheckMs ? Promise.resolve(cached.url) : verify(ctx, cached.url, info).then(function (url) { fresh = true; return url; });
      work = work.catch(function () { cache.delete(key); return race(ctx, jobs(ctx, source, info, quality), info).then(function (url) { fresh = true; return url; }); });
    } else work = race(ctx, jobs(ctx, source, info, quality), info).then(function (url) { fresh = true; return url; });
    work = work.then(function (url) { ctx.stop(); if (fresh) store(key, url); pending.delete(key); return url; }, function (error) { ctx.stop(); pending.delete(key); cache.delete(key); throw error; });
    pending.set(key, work);
    return work;
  }
  lx.on(lx.EVENT_NAMES.request, function (event) {
    if (!event || event.action !== 'musicUrl') return Promise.reject(fail('仅支持歌曲播放取链', 'business'));
    return resolveMusic(event.source, event.info && event.info.musicInfo || {}, event.info && event.info.type || '128k');
  });
  var sources = {};
  (CONFIG.focusQQWY ? ['tx', 'wy'] : ['tx', 'wy', 'kw', 'kg']).forEach(function (source) {
    sources[source] = { name: names[source], type: 'music', actions: ['musicUrl'], qualitys: source === 'tx' ? ['128k'] : ['128k', '320k', 'flac'] };
  });
  lx.send(lx.EVENT_NAMES.inited, { status: true, sources: sources });
})();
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
  platform: '轻量音源（四平台多源并行）',
  version: '2.1.0',
  author: '本地定制',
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
