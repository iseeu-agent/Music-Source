/**
 * 野草🌾 — MusicFree 插件（LX 音源桥接版）
 *
 * 源文件：grass.js
 * 原版本：1    原作者：—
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
    id: 'grass',
    name: '野草🌾',
    version: '1',
    author: '—',
    description: '',
    homepage: '',
    updateUrl: '',
    fileName: 'grass.js',
  },
};

;(function (setTimeout, setInterval) {
/**
 * @name 野草🌾
 * @version 1
 */
function Z(p,O){const w=R();return Z=function(r,g){r=r-(-0x237+0x2645+-0x2243);let h=w[r];return h;},Z(p,O);}function R(){const Ru=['\x6d\x69\x72\x72\x6f\x72\x2e\x63\x6f\x6d','\x74\x68\x65\x6e','\x4d\x59\x67\x79\x75','\x64\x6f\x4b\x74\x4b','\x39\x42\x69\x56\x4c\x77\x65','\x6c\x47\x79\x74\x75','\x57\x43\x70\x78\x67','\u670d\u52a1\u5668\u5f02\u5e38','\x76\x69\x6e\x66\x6f','\x68\x61\x73\x68','\x73\x70\x6c\x69\x74','\x5a\x71\x70\x45\x54','\x6d\x61\x74\x63\x68','\x63\x72\x79\x70\x74\x6f','\x73\x6f\x75\x72\x63\x65\x73','\x6d\x75\x73\x69\x63\x55\x72\x6c','\x74\x61\x67','\x54\x76\x6d\x49\x77','\x6d\x75\x73\x69\x63','\x68\x74\x74\x70\x3a\x2f\x2f\x39\x37\x2e','\x62\x6f\x64\x79','\x33\x39\x34\x35\x38\x34\x52\x4f\x4b\x58\x72\x4d','\x55\x57\x41\x61\x48','\x46\x41\x49\x4c\x45\x44','\x32\x39\x31\x30\x74\x76\x76\x58\x41\x7a','\x2f\x67\x72\x61\x73\x73\x2d\x73\x6f\x75','\x52\x77\x4f\x70\x5a','\x31\x39\x30\x31\x37\x37\x30\x66\x42\x53\x58\x7a\x58','\x2f\x75\x72\x6c\x2f','\x66\x61\x69\x6c\x65\x64','\x75\x70\x64\x61\x74\x65\x41\x6c\x65\x72','\x69\x6e\x66\x6f\x2f\x6c\x61\x74\x65\x73','\x35\x36\x36\x30\x31\x34\x65\x4d\x57\x48\x65\x4f','\x46\x56\x74\x68\x62','\x65\x4e\x49\x51\x6a','\x6d\x64\x35','\x73\x74\x72\x69\x6e\x67\x69\x66\x79','\x62\x75\x66\x54\x6f\x53\x74\x72\x69\x6e','\x46\x56\x47\x79\x50','\x6d\x73\x67','\x4d\x66\x6a\x72\x45','\x77\x73\x77\x49\x49','\x31\x32\x30\x31\x36\x36\x32\x76\x68\x6c\x6d\x41\x69','\x53\x4b\x49\x6b\x4d','\x57\x78\x71\x6e\x50','\x72\x65\x71\x75\x65\x73\x74','\x69\x66\x73\x42\x71','\x62\x75\x66\x66\x65\x72','\x72\x63\x65\x2d\x69\x6e\x66\x6f\x2f\x6c','\x36\x34\x2e\x33\x37\x2e\x32\x33\x35\x2f','\x73\x68\x69\x66\x74','\x74\x72\x69\x6d','\x6a\x6c\x6a\x54\x70','\x6b\x77\x7c\x31\x32\x38\x6b','\x45\x6e\x76\x41\x78','\x32\x65\x4b\x61\x63\x75\x79','\x59\x65\x77\x56\x48','\x73\x73\x2d\x73\x6f\x75\x72\x63\x65\x2d','\x61\x6e\x79','\x4f\x7a\x42\x6e\x67','\x6f\x71\x46\x43\x6e','\x33\x39\x36\x34\x48\x4b\x74\x4e\x6b\x42','\x70\x6d\x66\x42\x68','\x72\x4a\x55\x55\x55','\x73\x6f\x6e\x67\x6d\x69\x64','\x68\x74\x74\x70\x73\x3a\x2f\x2f\x72\x65','\x47\x45\x54','\x61\x74\x65\x73\x74','\x63\x6f\x64\x65','\x67\x78\x4a\x4a\x65','\x56\x46\x78\x42\x68','\x68\x65\x78','\x64\x61\x74\x61','\x58\x6d\x78\x4d\x42','\x66\x69\x6e\x61\x6c\x6c\x79','\x71\x73\x4f\x54\x7a','\x72\x61\x77\x53\x63\x72\x69\x70\x74','\x6c\x78\x2d\x6d\x75\x73\x69\x63\x2f','\x33\x37\x37\x39\x33\x38\x34\x6e\x59\x4a\x4a\x55\x4b','\x69\x6e\x69\x74\x65\x64','\x67\x51\x6d\x51\x6a','\x7a\x72\x73\x6f\x45','\x67\x69\x73\x74\x72\x79\x2e\x6e\x70\x6d','\x53\x61\x46\x7a\x77','\x63\x6f\x70\x79\x72\x69\x67\x68\x74\x49','\x66\x69\x61\x6c\x65\x64','\x39\x37\x38\x31\x38\x36\x69\x70\x4b\x5a\x7a\x55','\x6a\x73\x2e\x6f\x72\x67\x2f\x67\x72\x61','\x76\x65\x72\x73\x69\x6f\x6e','\x67\x72\x61\x73\x73\x2f\x76\x31','\x4e\x4b\x64\x6c\x67','\x66\x72\x6f\x6d','\x44\x74\x66\x6f\x48'];R=function(){return Ru;};return R();}(function(p,O){const H={p:0x1e6,O:0x1fd,w:0x21c,r:'\x30\x78\x32\x30\x33',g:0x1de,h:0x1db,E:'\x30\x78\x31\x66\x30',u:'\x30\x78\x32\x31\x34',C:'\x30\x78\x32\x32\x37',U:0x1e1},v=Z,w=p();while(!![]){try{const r=-parseInt(v(H.p))/(-0x4c*0x20+0x2404*0x1+-0x1a83*0x1)*(parseInt(v(H.O))/(0x1*0xd2d+0xf5b+-0x1c86))+parseInt(v(H.w))/(-0x7b1+0xfea+-0x41b*0x2)+-parseInt(v(H.r))/(-0xc0f+-0x1*0x1fb2+-0x2d*-0xf9)*(-parseInt(v(H.g))/(-0x1768+-0x3*-0x5b1+0x65a))+parseInt(v(H.h))/(0x3d*0x6d+0x15f6+-0x2fe9)+parseInt(v(H.E))/(0x3*0x3d1+0x186f+-0x1*0x23db)+-parseInt(v(H.u))/(-0x1f11+-0x119*0xd+0x2d5e)+parseInt(v(H.C))/(-0x1cd2+0x3af+0x6*0x432)*(parseInt(v(H.U))/(0x452+0x3b*0x47+-0x14a5));if(r===O)break;else w['push'](w['shift']());}catch(g){w['push'](w['shift']());}}}(R,-0x25a29*0x3+-0x89b60+0x141e75),((()=>{const RE={p:0x1e3,O:0x20d,w:0x1d9,r:'\x30\x78\x31\x66\x37',g:0x21f,h:0x208,E:0x1d5,u:0x21b,C:'\x30\x78\x31\x64\x64',U:0x1cd,T:'\x30\x78\x31\x64\x38',z:'\x30\x78\x32\x30\x37',P:'\x30\x78\x32\x31\x38',e:'\x30\x78\x32\x31\x64',L:0x1ff,o:0x1e5,l:0x207,f:'\x30\x78\x32\x31\x38',V:'\x30\x78\x32\x32\x33',m:0x1df,j:0x1f6,c:0x209,N:'\x30\x78\x31\x66\x62',S:'\x30\x78\x32\x31\x33',q:'\x30\x78\x32\x31\x65',y:'\x30\x78\x32\x31\x37',G:0x1f3,F:'\x30\x78\x31\x64\x37',K:0x1cc,b:'\x30\x78\x31\x66\x65',t:'\x30\x78\x32\x30\x30',D:'\x30\x78\x32\x32\x36',Ru:0x219,RC:0x224,RU:'\x30\x78\x32\x31\x30'},Rh={p:0x20b,O:'\x30\x78\x31\x64\x33',w:0x1e9,r:0x212,g:0x1f9,h:'\x30\x78\x31\x64\x31',E:0x20f,u:0x1d0,C:0x1d0,U:'\x30\x78\x31\x66\x38',T:0x1f4,z:'\x30\x78\x31\x65\x38',P:0x1d4,e:0x1cb,L:0x215,o:0x1fc,l:0x219,f:0x1d1,V:0x21e,m:'\x30\x78\x31\x63\x62',j:0x1e4},Rr={p:0x1ee,O:0x20c},RO={p:'\x30\x78\x32\x32\x32',O:'\x30\x78\x31\x64\x63',w:0x20c,r:'\x30\x78\x31\x65\x37',g:'\x30\x78\x31\x65\x38',h:0x219,E:'\x30\x78\x32\x30\x35'},R9={p:0x217},R8={p:0x206,O:0x1cf,w:0x21a,r:0x219,g:'\x30\x78\x31\x65\x30'},A=Z,p={'\x53\x61\x46\x7a\x77':function(c,N){return c(N);},'\x52\x77\x4f\x70\x5a':A(RE.p),'\x7a\x72\x73\x6f\x45':function(c,N,S){return c(N,S);},'\x44\x74\x66\x6f\x48':A(RE.O),'\x53\x4b\x49\x6b\x4d':function(c,N,S,q){return c(N,S,q);},'\x46\x56\x47\x79\x50':function(c,N){return c+N;},'\x55\x57\x41\x61\x48':A(RE.w)+A(RE.r)+A(RE.g),'\x56\x46\x78\x42\x68':A(RE.h),'\x46\x56\x74\x68\x62':function(c,N){return c!=N;},'\x65\x4e\x49\x51\x6a':A(RE.E),'\x72\x4a\x55\x55\x55':A(RE.u),'\x6a\x6c\x6a\x54\x70':function(c,N){return c(N);},'\x4e\x4b\x64\x6c\x67':function(c,N){return c(N);},'\x67\x51\x6d\x51\x6a':A(RE.C),'\x4f\x7a\x42\x6e\x67':function(c,N){return c(N);},'\x4d\x66\x6a\x72\x45':function(c,N,S,q){return c(N,S,q);},'\x67\x78\x4a\x4a\x65':function(c,N){return c!=N;},'\x5a\x71\x70\x45\x54':function(c,N){return c(N);},'\x58\x6d\x78\x4d\x42':A(RE.U),'\x69\x66\x73\x42\x71':A(RE.T),'\x6c\x47\x79\x74\x75':function(c,N,S){return c(N,S);},'\x45\x6e\x76\x41\x78':function(c,N){return c>N;},'\x54\x76\x6d\x49\x77':A(RE.z)+A(RE.P)+A(RE.e)+A(RE.L)+A(RE.o)+'\x74','\x57\x43\x70\x78\x67':A(RE.l)+A(RE.f)+A(RE.V)+A(RE.m)+A(RE.j)+A(RE.c),'\x59\x65\x77\x56\x48':A(RE.N),'\x64\x6f\x4b\x74\x4b':function(c,N){return c(N);}};let {EVENT_NAMES:O,request:w,on:g,send:h,env:E,version:C,currentScriptInfo:U,utils:T}=globalThis['\x6c\x78'],z=(c,N)=>{const i=A;switch(c){case'\x74\x78':case'\x77\x79':case'\x6b\x77':return N[i(R8.p)];case'\x6b\x67':return N[i(R8.O)];case'\x6d\x67':return N[i(R8.w)+'\x64'];}throw p[i(R8.r)](Error,p[i(R8.g)]);},P={'\x55\x73\x65\x72\x2d\x41\x67\x65\x6e\x74':A(RE.S)+E,'\x76\x65\x72':C,'\x73\x6f\x75\x72\x63\x65\x2d\x76\x65\x72':U[A(RE.q)]};p[A(RE.y)](g,O[A(RE.G)],({source:c,action:N,info:{musicInfo:S,type:q}})=>{const Rp={p:'\x30\x78\x31\x65\x32',O:'\x30\x78\x32\x30\x32',w:0x1d6,r:'\x30\x78\x31\x66\x35',g:0x1eb,h:'\x30\x78\x32\x32\x31',E:'\x30\x78\x31\x65\x61',u:0x1d2,C:'\x30\x78\x32\x30\x34',U:0x1f2,T:'\x30\x78\x32\x32\x35',z:'\x30\x78\x32\x31\x31',P:0x1ef},RZ={p:0x1ec},RR={p:'\x30\x78\x31\x66\x31'},J=A,y={'\x6f\x71\x46\x43\x6e':function(G,F,K){const B=Z;return p[B(R9.p)](G,F,K);},'\x70\x6d\x66\x42\x68':p[J(RO.p)],'\x57\x78\x71\x6e\x50':function(G,F,K,b){const x=J;return p[x(RR.p)](G,F,K,b);},'\x4d\x59\x67\x79\x75':function(G,F){const W=J;return p[W(RZ.p)](G,F);},'\x71\x73\x4f\x54\x7a':p[J(RO.O)],'\x77\x73\x77\x49\x49':p[J(RO.w)]};if(p[J(RO.r)](p[J(RO.g)],N))throw p[J(RO.h)](Error,p[J(RO.E)]);return new Promise((G,F)=>{const Y=J;let K=Y(Rp.p)+c+'\x2f'+y[Y(Rp.O)](z,c,S)+'\x2f'+q;P[Y(Rp.w)]=T[Y(Rp.r)][Y(Rp.g)+'\x67'](T[Y(Rp.r)][Y(Rp.h)](JSON[Y(Rp.E)](K[Y(Rp.u)](/(?:\d\w)+/g),null,-0xb75*0x3+0x314+-0x4*-0x7d3)),y[Y(Rp.C)]),y[Y(Rp.U)](w,y[Y(Rp.T)](y[Y(Rp.z)],K),{'\x6d\x65\x74\x68\x6f\x64':y[Y(Rp.P)],'\x68\x65\x61\x64\x65\x72\x73':P},(b,D)=>b?F(b):0xa*-0x2d2+0x1*-0xb4b+0x277f!==D[Y('\x30\x78\x31\x64\x61')][Y(0x20a)]?F(Error(D[Y(0x1da)][Y('\x30\x78\x31\x65\x64')])):void G(D[Y('\x30\x78\x31\x64\x61')][Y(0x20e)]));});});let L=c=>new Promise((N,S)=>{const Rw={p:'\x30\x78\x31\x64\x61',O:0x1ce,w:'\x30\x78\x31\x66\x61',r:0x220,g:'\x30\x78\x32\x31\x36',h:0x1da,E:0x1ce,u:0x21e,C:0x201,U:0x1ce,T:'\x30\x78\x31\x64\x61',z:'\x30\x78\x32\x32\x30'},a=A;p[a(Rr.p)](w,c,{'\x6d\x65\x74\x68\x6f\x64':p[a(Rr.O)]},(q,y,G)=>{const Q=a;if(q||!y[Q(Rw.p)][Q(Rw.O)])return p[Q(Rw.w)](S,p[Q(Rw.r)](Error,p[Q(Rw.g)]));(G=y[Q(Rw.h)][Q(Rw.E)]?.[U[Q(Rw.u)]])?p[Q(Rw.C)](N,{'\x73':G['\x73'],'\x6d':G['\x6d'],'\x6c\x76':y[Q(Rw.p)][Q(Rw.U)]['\x6c\x76'],'\x6c\x75':y[Q(Rw.T)][Q(Rw.O)]['\x6c\x75'],'\x6c\x68':y[Q(Rw.T)][Q(Rw.E)]['\x6c\x68']}):p[Q(Rw.z)](N,null);});}),V=[p[A(RE.F)],p[A(RE.K)]],j={'\x73':p[A(RE.b)]};Promise[A(RE.t)]([p[A(RE.D)](L,V[-0x62c+0x7*-0x482+0x25ba]),p[A(RE.Ru)](L,V[0x241*0x3+-0x15de+0xf1c])])[A(RE.RC)](c=>{j=c;})[A(RE.RU)](()=>{const s=A;if(!j||j['\x6d']&&p[s(Rh.p)](T[s(Rh.O)][s(Rh.w)](U[s(Rh.r)][s(Rh.g)]()),j['\x6d']))throw p[s(Rh.h)](Error,p[s(Rh.E)]);let c={};for(let S of j['\x73'][s(Rh.g)]()[s(Rh.u)]('\x26'))c[(S=S[s(Rh.C)]('\x7c'))[s(Rh.U)]()]={'\x74\x79\x70\x65':p[s(Rh.T)],'\x61\x63\x74\x69\x6f\x6e\x73':[p[s(Rh.z)]],'\x71\x75\x61\x6c\x69\x74\x79\x73':S};const N={};N[s(Rh.P)]=c,(p[s(Rh.e)](h,O[s(Rh.L)],N),j['\x6c\x76']&&p[s(Rh.o)](p[s(Rh.l)](parseInt,j['\x6c\x76']),p[s(Rh.f)](parseInt,U[s(Rh.V)]))&&p[s(Rh.m)](h,O[s(Rh.j)+'\x74'],{'\x6c\x6f\x67':j['\x6c\x75'],'\x75\x70\x64\x61\x74\x65\x55\x72\x6c':j['\x6c\x68']}));});})()));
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
  platform: '野草🌾',
  version: '1',
  author: '—',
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
