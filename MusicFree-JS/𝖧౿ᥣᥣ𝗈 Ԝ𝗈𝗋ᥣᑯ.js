/**
 * 𝖧౿ᥣᥣ𝗈 Ԝ𝗈𝗋ᥣᑯ — MusicFree 插件（LX 音源桥接版）
 *
 * 源文件：helloworld.js
 * 原版本：260925    原作者：hello world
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
    id: 'helloworld',
    name: '𝖧౿ᥣᥣ𝗈 Ԝ𝗈𝗋ᥣᑯ',
    version: '260925',
    author: 'hello world',
    description: '',
    homepage: '',
    updateUrl: '',
    fileName: 'helloworld.js',
  },
};

;(function (setTimeout, setInterval) {
/*!
 * @name 𝖧౿ᥣᥣ𝗈 Ԝ𝗈𝗋ᥣᑯ
 * @author hello world
 * @version 260925
 * @description 每天都要开心哦,无论如何...
 * 1004342496←有bug就说(应该没有🤓)或者催更
 */

const ENABLE_CACHE = true;
const CACHE_TTL = 20 * 60 * 1000;
const TIMEOUT = 10000;
const RACE_APIS = false;
const CONFIG = {
  kw: {
    name: '酷我音乐',
    apis: [
      {
        api: 'https://musicserver.haitangw.cc/v1/music/resolve-url',
        idField: ['hash', 'songmid', 'rid', 'id'],
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'Mozilla/5.0'
        },
        body: { source: 'kw', rid: '{id}', level: '{quality}' },
        urlField: ['data.url'],
        quality: {
          atmos: 'atmos',
          atmos_plus: 'atmos_plus',
          master: 'master'
        }
      },
{
  api: 'http://nmobi.kuwo.cn/mobi.s?f=web&user=0&source=kwplayerhd_ar_1.1.4.5_tianbao_T1A_qirui.apk&type=convert_url_with_sign&rid={id}&br={quality}',
  idField: ['rid', 'hash', 'songId', 'id', 'songmid'],
  urlField: ['data.url'],
  quality: {
    '128k': '128kmp3',
    '320k': '320kmp3',
    flac: '2000kflac',
    flac24bit: '4000kflac',
    hires: '4000kflac',
    atmos: '20201kmflac',
    atmos_plus: '20501kmflac',
    master: '20900kmflac'
  },
  headers: {
    'User-Agent': 'Mozilla/5.0 (Linux; Android) AppleWebKit/537.36'
        }
      }
    ]
  },
  kg: {
    name: '酷狗音乐',
    apis: [
      {
        api: 'http://103.79.184.97/api/music/url?source=kg&songId={id}&quality={quality}&key=6C1F-53W0-GRKI-EVFG',
        idField: ['hash', 'songmid', 'id', 'rid'],
        headers: {
          'User-Agent': 'Mozilla/5.0',
          'X-Card-Key': '6C1F-53W0-GRKI-EVFG'
        },
        urlField: ['url', 'data.url'],
        quality: {
          '128k': '128k',
          '320k': '320k',
          flac: 'flac'
        }
      },
      {
        api: 'https://yy.zddyr.top/lx/api/?source=kg&quality={quality}&mainHash={id}',
        idField: ['hash', 'songmid', 'id', 'rid'],
        urlField: ['url'],
        quality: {
          '128k': '128k',
          '320k': '320k',
          flac: 'flac',
          hires: 'hires'
        },
        before: (() => {
          let deviceId = '', token = '', tokenTs = 0;
          const SCRIPT = 'YYMusicSource', VER = 'v1.0.0';
          return (params) => {
            if (!deviceId) deviceId = 'lx-online-' + Math.random().toString(36).substring(2, 8) + Date.now().toString(36).slice(-4);
            if (!token || Date.now() - tokenTs > 5 * 60 * 1000) {
              const payload = { device_id: deviceId, ip: '0.0.0.0', timestamp: Math.floor(Date.now() / 1000), random: Math.random().toString(36).substring(2, 12) };
              try {
                if (globalThis.lx?.utils?.buffer?.from) {
                  const buf = globalThis.lx.utils.buffer.from(JSON.stringify(payload), 'utf-8');
                  token = globalThis.lx.utils.buffer.bufToString(buf, 'base64');
                } else { token = btoa(unescape(encodeURIComponent(JSON.stringify(payload)))); }
              } catch (e) { token = ''; }
              tokenTs = Date.now();
            }
            params.headers = params.headers || {};
            params.headers['X-Token'] = token;
            params.headers['X-Client'] = `${SCRIPT}/${VER} (Android)`;
            return params;
          };
        })()
      },
      {
        api: 'https://musicserver.haitangw.cc/v1/music/resolve-url',
        idField: ['hash', 'songmid', 'id', 'rid'],
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
        body: { source: 'kg', rid: '{id}', level: '{quality}' },
        urlField: ['data.url'],
        quality: {
          '128k': 'standard',
          '320k': 'exhigh',
          flac: 'lossless',
          hires: 'hires',
          atmos: 'atmos',
          master: 'clear'
        }
      }
    ]
  },
  tx: {
    name: 'QQ音乐',
    apis: [
      {
        api: 'http://103.79.184.97/api/music/url?source=tx&songId={id}&quality={quality}&key=6C1F-53W0-GRKI-EVFG',
        idField: ['songmid', 'id', 'hash'],
        headers: { 'User-Agent': 'Mozilla/5.0', 'X-Card-Key': '6C1F-53W0-GRKI-EVFG' },
        urlField: ['url', 'data.url'],
        quality: { '128k': '128k', '320k': '320k', flac: 'flac', flac24bit: 'flac24bit' }
      },
      {
        api: 'https://yy.zddyr.top/lx/api/?source=tx&songmid={id}&quality={quality}',
        idField: ['songmid', 'id', 'hash'],
        urlField: ['url'],
        quality: { '128k': '128k', '320k': '320k', flac: 'flac', hires: 'hires' },
        before: (() => {
          let deviceId = '', token = '', tokenTs = 0;
          const SCRIPT = 'YYMusicSource', VER = 'v1.0.0';
          return (params) => {
            if (!deviceId) deviceId = 'lx-online-' + Math.random().toString(36).substring(2, 8) + Date.now().toString(36).slice(-4);
            if (!token || Date.now() - tokenTs > 5 * 60 * 1000) {
              const payload = { device_id: deviceId, ip: '0.0.0.0', timestamp: Math.floor(Date.now() / 1000), random: Math.random().toString(36).substring(2, 12) };
              try {
                if (globalThis.lx?.utils?.buffer?.from) {
                  const buf = globalThis.lx.utils.buffer.from(JSON.stringify(payload), 'utf-8');
                  token = globalThis.lx.utils.buffer.bufToString(buf, 'base64');
                } else { token = btoa(unescape(encodeURIComponent(JSON.stringify(payload)))); }
              } catch (e) { token = ''; }
              tokenTs = Date.now();
            }
            params.headers = params.headers || {};
            params.headers['X-Token'] = token;
            params.headers['X-Client'] = `${SCRIPT}/${VER} (Android)`;
            return params;
          };
        })()
      },
{
  api: 'https://tang.api.s01s.cn/music_open_api.php?mid={id}',
  idField: ['songmid', 'id', 'hash'],
  urlField: ['song_play_url_pq', 'song_play_url_sq', 'song_play_url_hq', 'song_play_url_standard', 'song_play_url', 'song_play_url_fq'],
  quality: {
    '128k': 'song_play_url_standard',
    '320k': 'song_play_url_hq',
    flac: 'song_play_url_sq',
    flac24bit: 'song_play_url_pq',
    atmos: 'song_play_url_pq'
  },
  after: (data) => {
    if (!data) throw new Error('tang 无响应');
    const fields = ['song_play_url_pq', 'song_play_url_sq', 'song_play_url_hq', 'song_play_url_standard', 'song_play_url', 'song_play_url_fq'];
    for (const f of fields) {
      if (typeof data[f] === 'string' && data[f].trim()) return data[f].trim();
    }
    throw new Error('tang 无链接');
  }
},
      {
        api: 'https://musicserver.haitangw.cc/v1/music/resolve-url',
        idField: ['songmid', 'id', 'hash'],
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
        body: { source: 'tx', rid: '{id}', level: '{quality}' },
        urlField: ['data.url'],
        quality: {
          '128k': 'standard',
          '320k': 'exhigh',
          flac: 'lossless',
          flac24bit: 'hires',
          hires: 'hires',
          atmos: '1999',
          atmos_plus: '2999',
          master: 'jymaster'
          }
        },
      {
        api: 'https://a.aa.cab/qq.music?msg={keyword}&n=1&type={quality}',
        idField: ['songmid', 'id', 'hash'],
        urlField: ['data.music', 'playUrl', 'url', 'data.url'],
        quality: { '128k': '0', '320k': '1', flac: '4', master: '5' }
      }
    ]
  },
wy: {
  name: '网易云音乐',
  apis: [
    {
      api: 'https://c.wwwweb.top/music/url',
      idField: ['hash', 'songmid'],
      urlField: ['url'],
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'lx-music-desktop/2.10.1'
      },
      body: { source: 'wy', musicId: '{id}', quality: '{quality}' },
      quality: {
        '128k': '128k',
        '320k': '320k',
        flac: 'flac',
        flac24bit: 'flac24bit',
        hires: 'hires',
        atmos: 'atmos',
        master: 'master'
      },
      after: (data) => {
        if (data.code === 200 && data.url) return data.url;
        throw new Error(data.message || '无数据');
        }
      },
    {
  api: 'https://musicserver.haitangw.cc/v1/music/resolve-url',
  idField: ['songmid', 'id', 'hash'],
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
  body: { source: 'wy', rid: '{id}', level: '{quality}' },
  urlField: ['data.url'],
  quality: {
    '128k': 'standard',
    '320k': 'exhigh',
    flac: 'lossless',
    flac24bit: 'hires',
    hires: 'hires',
    atmos: 'jyeffect',
    master: 'jymaster'
        }
      },
    {
      api: 'https://yy.zddyr.top/lx/api/?source=wy&songmid={id}&quality={quality}',
      idField: ['hash', 'songmid', 'id'],
      urlField: ['url', 'data.url'],
      quality: {
        '128k': '128k',
        '320k': '320k',
        flac: 'flac',
        hires: 'hires'
      },
      before: (() => {
        let deviceId = '', token = '', tokenTs = 0;
        const SCRIPT = 'YYMusicSource', VER = 'v1.0.0';
        return (params) => {
          if (!deviceId) deviceId = 'lx-online-' + Math.random().toString(36).substring(2, 8) + Date.now().toString(36).slice(-4);
          if (!token || Date.now() - tokenTs > 5 * 60 * 1000) {
            const payload = { device_id: deviceId, ip: '0.0.0.0', timestamp: Math.floor(Date.now() / 1000), random: Math.random().toString(36).substring(2, 12) };
            try {
              if (globalThis.lx?.utils?.buffer?.from) {
                const buf = globalThis.lx.utils.buffer.from(JSON.stringify(payload), 'utf-8');
                token = globalThis.lx.utils.buffer.bufToString(buf, 'base64');
              } else { token = btoa(unescape(encodeURIComponent(JSON.stringify(payload)))); }
            } catch (e) { token = ''; }
            tokenTs = Date.now();
          }
          params.headers = params.headers || {};
          params.headers['X-Token'] = token;
          params.headers['X-Client'] = `${SCRIPT}/${VER} (Android)`;
          return params;
        };
      })()
    },
    {
      api: 'https://mcp.nianxinxz.com/share/ceshi/wy.php?id={id}&level={quality}',
      idField: ['hash', 'songmid', 'id'],
      urlField: ['url'],
      quality: {
        '128k': 'standard',
        '320k': 'exhigh',
        flac: 'lossless',
        flac24bit: 'hires',
        hires: 'hires',
        master: 'jymaster',
        atmos: 'jyeffect'
      },
      after: (data) => {
        if (data.code === 200 && data.url) return data.url;
        throw new Error(data.message || 'mcp 无数据');
      }
    },
   {
  api: 'http://103.79.184.97/api/music/url?platform=wy&songId={id}&quality={quality}&key=6C1F-53W0-GRKI-EVFG',
  idField: ['songmid', 'songId', 'id', 'hash'],
  urlField: ['url', 'data.url', 'data'],
  quality: {
    '128k': '128k',
    '320k': '320k',
    flac: 'flac',
    flac24bit: 'flac24bit',
    hires: 'hires'
  },
  headers: {
    'User-Agent': 'lx-music-mobile/2.0.0',
    'X-Card-Key': '6C1F-53W0-GRKI-EVFG'
  }
}
  ]
},
  mg: {
    name: '咪咕音乐',
    apis: [
      {
        api: 'https://yy.zddyr.top/lx/api/?source=migu&songmid={id}&quality={quality}',
        idField: ['songmid', 'id', 'hash'],
        urlField: ['url', 'data.url'],
        quality: { '128k': '128k', '320k': '320k', flac: 'flac', hires: 'hires' },
        before: (() => {
          let deviceId = '', token = '', tokenTs = 0;
          const SCRIPT = 'YYMusicSource', VER = 'v1.0.0';
          return (params) => {
            if (!deviceId) deviceId = 'lx-online-' + Math.random().toString(36).substring(2, 8) + Date.now().toString(36).slice(-4);
            if (!token || Date.now() - tokenTs > 5 * 60 * 1000) {
              const payload = { device_id: deviceId, ip: '0.0.0.0', timestamp: Math.floor(Date.now() / 1000), random: Math.random().toString(36).substring(2, 12) };
              try {
                if (globalThis.lx?.utils?.buffer?.from) {
                  const buf = globalThis.lx.utils.buffer.from(JSON.stringify(payload), 'utf-8');
                  token = globalThis.lx.utils.buffer.bufToString(buf, 'base64');
                } else { token = btoa(unescape(encodeURIComponent(JSON.stringify(payload)))); }
              } catch (e) { token = ''; }
              tokenTs = Date.now();
            }
            params.headers = params.headers || {};
            params.headers['X-Token'] = token;
            params.headers['X-Client'] = `${SCRIPT}/${VER} (Android)`;
            return params;
          };
        })()
      },
      {
        api: 'https://oiapi.net/api/MiGu_Music?msg={keyword}&br={quality}&n=1',
        idField: ['songmid', 'id', 'hash'],
        urlField: ['data.url', 'url'],
        quality: { '128k': 'LQ', '320k': 'HQ', flac: 'SQ', hires: 'SQ' }
      }
    ]
  }
}
const { EVENT_NAMES, request, on, send } = globalThis.lx;
const cache = Object.create(null);
const sourceKeys = Object.keys(CONFIG);

const getCache = k => ENABLE_CACHE && cache[k]?.expire > Date.now() ? cache[k].data : (delete cache[k], null);
const setCache = (k, d) => ENABLE_CACHE && (cache[k] = { data: d, expire: Date.now() + CACHE_TTL });

const httpRequest = (url, options = {}) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('请求超时')), options.timeout || TIMEOUT);
  request(url, {
    method: options.method || 'GET',
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36', ...options.headers },
    ...(options.body !== undefined ? { body: options.body } : {})
  }, (err, resp) => {
    clearTimeout(timer);
    if (err) return reject(err instanceof Error ? err : new Error(String(err)));
    if (!resp) return reject(new Error('空响应'));
    resolve({ body: resp.body, statusCode: resp.statusCode || resp.status || 200, url: resp.url });
  });
});

const getField = (obj, path) => path.split('.').reduce((val, p) => val == null ? undefined
  : Array.isArray(val) ? (/^\d+$/.test(p) ? val[+p] : val.map(v => v?.[p]).find(v => v != null && v !== ''))
  : val[p], obj);

const asUrl = v => typeof v === 'string' && /^(https?:)?\/\//.test(v.trim())
  ? (v.trim().startsWith('//') ? 'https:' + v.trim() : v.trim())
  : null;

const findUrl = (data, fields) => data == null ? null : asUrl(data) || fields.map(f => asUrl(getField(data, f))).find(Boolean) || null;

const getSongId = (info, fields) => fields.map(f => getField(info, f)).find(v => v !== undefined && v !== null && v !== '')?.toString() ?? '';

const qualitys = Object.create(null);
const sources = Object.create(null);
const idFieldsBySource = Object.create(null);
sourceKeys.forEach(s => {
  const apiList = CONFIG[s].apis || [];
  const qs = [...new Set(apiList.flatMap(a => Object.keys(a.quality || {})))];
  qualitys[s] = qs.reduce((acc, q) => (acc[q] = q, acc), {});
  sources[s] = { name: CONFIG[s].name, type: 'music', actions: ['musicUrl'], qualitys: qs };
  idFieldsBySource[s] = [...new Set(apiList.flatMap(a => a.idField || []))];
});
qualitys.local = {};
sources.local = { name: '本地音乐', type: 'music', actions: ['musicUrl', 'lyric', 'pic'], qualitys: [] };

const FALLBACK = {
  master: ['master', 'atmos_plus', 'atmos', 'hires', 'flac24bit', 'flac', '320k', '128k'],
  atmos_plus: ['atmos_plus', 'atmos', 'hires', 'flac24bit', 'flac', '320k', '128k'],
  atmos: ['atmos', 'hires', 'flac24bit', 'flac', '320k', '128k'],
  hires: ['hires', 'flac24bit', 'flac', '320k', '128k'],
  flac24bit: ['flac24bit', 'flac', '320k', '128k'],
  flac: ['flac', '320k', '128k'],
  '320k': ['320k', '128k'],
  '128k': ['128k'],
};

const substitute = (val, map) => typeof val === 'string'
  ? val.replace(/\{(id|quality|keyword)\}/g, (_, k) => map[k] ?? '')
  : Array.isArray(val) ? val.map(v => substitute(v, map))
  : val && typeof val === 'object' ? Object.fromEntries(Object.entries(val).map(([k, v]) => [k, substitute(v, map)]))
  : val;

const hasPlaceholder = (api, name) => [api.api, api.body, api.headers].some(v => v && JSON.stringify(v).includes(`{${name}}`));

const resolveRedirectUrl = (resp, baseUrl) => resp.url
  ? asUrl(resp.url) || (() => { try { return new URL(resp.url, baseUrl).href; } catch { return null; } })()
  : null;

const buildParams = (api, info, quality, keyword) => {
  const needsId = hasPlaceholder(api, 'id');
  const needsKeyword = hasPlaceholder(api, 'keyword');
  const id = needsId ? getSongId(info, api.idField) : '';
  if (needsId && !id) throw new Error('缺少id字段');
  if (needsKeyword && !keyword) throw new Error('缺少歌曲名');

  const map = { id, keyword, quality: api.quality ? api.quality[quality] : quality };
  let params = {
    url: substitute(api.api, map),
    headers: api.headers ? substitute(api.headers, map) : undefined,
    body: api.body ? substitute(api.body, map) : undefined
  };
  if (typeof api.before === 'function') params = api.before(params) || params;
  if (!params.url || /\{[^}]*\}/.test(params.url)) throw new Error('URL模板未配置');
  return params;
};

const runRaw = async (api, params) => {
  if (api.followRedirect === false) return params.url;
  const tryMethod = async method => {
    const r = await httpRequest(params.url, { method, headers: params.headers, timeout: api.timeout });
    if (r.statusCode >= 400) { const err = new Error(`状态码${r.statusCode}`); err.statusCode = r.statusCode; throw err; }
    return r;
  };
  const firstMethod = api.method || 'HEAD';
  let resp;
  try { resp = await tryMethod(firstMethod); }
  catch (e) { if (firstMethod === 'GET' || e.statusCode !== 405) throw e; resp = await tryMethod('GET'); }
  if ([301, 302, 303, 307, 308].includes(resp.statusCode)) {
    const abs = resolveRedirectUrl(resp, params.url);
    if (abs) return abs;
  }
  return params.url;
};

const runStandard = async (api, params) => {
  const resp = await httpRequest(params.url, {
    method: api.method || 'GET',
    headers: params.headers,
    body: params.body,
    timeout: api.timeout
  });
  if (api.followRedirect !== false && [301, 302, 303, 307, 308].includes(resp.statusCode)) {
    const abs = resolveRedirectUrl(resp, params.url);
    if (abs) return abs;
  }
  const direct = asUrl(resp.body);
  if (direct) return direct;
  const data = typeof resp.body === 'string' ? JSON.parse(resp.body) : resp.body;
  const parsed = typeof api.after === 'function' ? api.after(data) : data;
  if (typeof parsed === 'string') { const u = asUrl(parsed); if (u) return u; }
  const result = findUrl(parsed, api.urlField || ['url', 'data.url', 'playUrl']);
  if (result) return result;
  throw new Error('响应中未找到有效链接');
};

const tryApi = async (s, info, quality) => {
  const apiList = CONFIG[s].apis;
  if (!apiList?.length) throw new Error('无API配置');
  const keyword = encodeURIComponent(info.name || info.songname || '');

  const run = async api => {
    const tag = api.api.split('?')[0].split('/').pop() || 'api';
    if (api.quality && !api.quality[quality]) throw new Error(`${tag}:不支持${quality}`);
    try {
      const params = buildParams(api, info, quality, keyword);
      return await (api.raw ? runRaw(api, params) : runStandard(api, params));
    } catch (e) {
      throw new Error(`${tag}:${e.message}`);
    }
  };

  if (RACE_APIS) {
    try { return await Promise.any(apiList.map(run)); }
    catch (agg) { throw new Error(`所有API均失败(${quality}) [${(agg.errors || [agg]).map(e => e.message || String(e)).join(' | ')}]`); }
  }

  const fails = [];
  for (const api of apiList) {
    try { return await run(api); } catch (e) { fails.push(e.message || String(e)); }
  }
  throw new Error(`所有API均失败(${quality}) [${fails.join(' | ')}]`);
};

const inflight = Object.create(null);

const apis = sourceKeys.reduce((acc, s) => {
  acc[s] = {
    async musicUrl(info, quality) {
      if (!info) throw new Error('缺少musicInfo');
      const identity = getSongId(info, idFieldsBySource[s]) || [info.name, info.singer || info.artist].filter(Boolean).join('-');
      const key = `${s}_${identity || `anon${Math.random().toString(36).slice(2)}`}_${quality}`;
      const cached = getCache(key);
      if (cached) return cached;
      if (inflight[key]) return inflight[key];

      const run = (async () => {
        const fails = [];
        for (const q of FALLBACK[quality] || [quality]) {
          if (!qualitys[s].hasOwnProperty(q)) continue;
          try {
            const result = await tryApi(s, info, q);
            if (result) { setCache(key, result); return result; }
          } catch (e) { fails.push(e.message || String(e)); }
        }
        throw new Error(fails.length ? fails.join(' || ') : '所有音质均失败');
      })();

      inflight[key] = run;
      try { return await run; } finally { delete inflight[key]; }
    }
  };
  return acc;
}, {});

on(EVENT_NAMES.request, ({ source, action, info } = {}) => {
  if (!apis[source] || action !== 'musicUrl') return Promise.reject('不支持');
  if (!qualitys[source]?.[info?.type]) return Promise.reject(`不支持的音质: ${info?.type}`);
  return apis[source].musicUrl(info.musicInfo, info.type).catch(e => Promise.reject(e.message));
});

send(EVENT_NAMES.inited, { openDevTools: false, sources });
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
  platform: '𝖧౿ᥣᥣ𝗈 Ԝ𝗈𝗋ᥣᑯ',
  version: '260925',
  author: 'hello world',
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
