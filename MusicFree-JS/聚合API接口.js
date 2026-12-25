/**
 * 聚合API接口 — MusicFree 插件（LX 音源桥接版）
 *
 * 来源：https://github.com/pdone/lx-music-source/juhe/latest.js
 * 原版本：3    原作者：lerd
 * 仓库健康状态：异常（部分后端不稳定）
 * 原 LX 脚本 action：musicUrl
 * 注：原 LX 脚本仅实现 musicUrl，未自带搜索（洛雪客户端侧搜索）；
 *     MusicFree 的 search 可能返回空，但可作为播放地址解析源使用。
 *
 * 转换依据：https://github.com/maotoumao/musicfree-skills (musicfree-plugin-dev)
 * 实现方式：内嵌原始 LX 音源脚本，前置 shim 提供 globalThis.lx 运行时，
 *          将 MusicFree 的 search / getMediaSource / getLyric 桥接到
 *          LX 的 EVENT_NAMES.request 事件；不臆造任何接口。
 * 依赖内置模块：axios, crypto-js
 */

// ==================== MusicFree 适配器（桥接层） ====================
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

// 挂载 LX 运行时，随后执行内嵌的原始 LX 音源脚本
const __mf_prev_lx = globalThis.lx;
globalThis.lx = {
  EVENT_NAMES: __mf_EVENT_NAMES,
  request: __mf_request,
  on: __mf_on,
  send: __mf_send,
  utils: __mf_utils,
  env: 'android',
  version: '1.0.1',
  currentScriptInfo: {
    id: 'juhe',
    name: '聚合API接口',
    version: '3',
    author: 'lerd',
    description: '',
    homepage: '',
    updateUrl: '',
    fileName: 'juhe.js',
  },
};

;(function () {
/*!
 * @name 聚合API接口 (CF)
 * @description v3
 * @version 3
 * @author lerd
 */
let{stringify:t,parse:a}=JSON;let x=(r)=>{throw new Error(r)};let{EVENT_NAMES:n,request:b,on,send:y,version:v}=globalThis.lx;let A='https://api.music.lerd.dpdns.org';let h=(u,o={method:'GET'})=>new Promise((s,j)=>{b(u,o,(e,r)=>{if(e)return j(e);s(r)})});h(A+'/init.conf').then(r=>{if(r.body.code!==200)x("脚本初始化失败");let U=r.body.data;if(U.update.version>v)y(n.updateAlert,U.update);y(n.inited,U.init);}).catch(e=>x(e));on(n.request,async({action,source,info})=>{let r=await h(`${A}/${source}`,{method:'POST',body:t(info),headers:{'Content-Type':'application/json'}});let B=r.body;if(B.code===200)return B.data.url;else if(B.code===303){let S=a(t(B.data));let D=S.request;let F=S.response;try{let z=await h(encodeURI(D.url),D.options);if(F.check.key.reduce((a,c)=>a&&a[c],z)==F.check.value){let u=F.url.reduce((a,c)=>a&&a[c],z);if(u.startsWith("http"))return u;}}catch(e){x(e)}}else x(B.msg);});
})();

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

module.exports = {
  platform: '聚合API接口',
  version: '3',
  author: 'lerd',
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
    // 按 id+source 去重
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
