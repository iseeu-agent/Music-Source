/**
 * 野花🌷 — MusicFree 插件（LX 音源桥接版）
 *
 * 源文件：flower.js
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
    id: 'flower',
    name: '野花🌷',
    version: '1',
    author: '—',
    description: '',
    homepage: '',
    updateUrl: '',
    fileName: 'flower.js',
  },
};

;(function (setTimeout, setInterval) {
/**
 * @name 野花🌷
 * @version 1
 */
(function(p,O){const d={p:0xfe,O:'\x30\x78\x31\x30\x65',w:'\x30\x78\x31\x31\x63',r:0x109,g:0xc3,h:0xb6,E:0x117,u:0x112,C:'\x30\x78\x31\x30\x61',U:0xdf,T:0xe5},v=Z,w=p();while(!![]){try{const r=-parseInt(v(d.p))/(-0x15*0x121+-0x168b+0x3*0xf6b)*(-parseInt(v(d.O))/(-0x1*0xec6+0x3*-0x41f+0x1b25*0x1))+parseInt(v(d.w))/(0x1e01*0x1+0x844*0x3+-0x1*0x36ca)+parseInt(v(d.r))/(-0x25+0x7c6+-0x79d)*(parseInt(v(d.g))/(-0x422*-0x3+0x9*0x2c+0x2c9*-0x5))+-parseInt(v(d.h))/(0x10fe+0xd65*0x1+-0x1e5d*0x1)+-parseInt(v(d.E))/(-0x19*0x82+-0x4f*-0x7d+-0x3*0x89e)+parseInt(v(d.u))/(-0x1cc9+0x1746+0x2b*0x21)*(parseInt(v(d.C))/(0x1460+-0x1787+-0x66*-0x8))+-parseInt(v(d.U))/(-0x67*-0x25+-0x25e4+0x170b*0x1)*(parseInt(v(d.T))/(-0x3*0xcaa+0x1a1d+0x1b4*0x7));if(r===O)break;else w['push'](w['shift']());}catch(g){w['push'](w['shift']());}}}(R,-0x658f*-0x11+0x78e4a+-0xf38*0x71),((()=>{const Ro={p:'\x30\x78\x66\x39',O:'\x30\x78\x65\x30',w:'\x30\x78\x31\x30\x63',r:'\x30\x78\x64\x35',g:0xe6,h:'\x30\x78\x66\x37',E:'\x30\x78\x63\x35',u:'\x30\x78\x31\x30\x30',C:'\x30\x78\x66\x33',U:0xe8,T:'\x30\x78\x64\x34',z:0xe2,P:0x110,e:'\x30\x78\x31\x30\x66',L:0xd0,o:0x107,l:'\x30\x78\x65\x32',f:0x110,V:0xee,m:0xf1,j:'\x30\x78\x65\x61',c:'\x30\x78\x31\x30\x64',N:'\x30\x78\x66\x64',S:0x105,q:0xec,y:0xde,G:'\x30\x78\x31\x30\x32',F:'\x30\x78\x62\x61',K:0x118,b:'\x30\x78\x64\x31',t:'\x30\x78\x65\x34',D:0xff,Rl:0xd8,Rf:0x108,RV:0xdc,Rm:'\x30\x78\x66\x32',Rj:'\x30\x78\x63\x37',Rc:'\x30\x78\x63\x31'},RL={p:0xd7,O:'\x30\x78\x31\x30\x34',w:'\x30\x78\x66\x30',r:'\x30\x78\x66\x35',g:0xef,h:0xf2,E:'\x30\x78\x62\x64',u:'\x30\x78\x65\x66',C:0xcf,U:'\x30\x78\x63\x66',T:'\x30\x78\x66\x61',z:'\x30\x78\x31\x31\x64',P:0xdb,e:'\x30\x78\x66\x34',L:0x11a,o:'\x30\x78\x62\x66',l:0xe3,f:'\x30\x78\x31\x31\x34',V:'\x30\x78\x66\x38',m:'\x30\x78\x62\x61',j:'\x30\x78\x64\x39',c:'\x30\x78\x31\x31\x33'},RP={p:0xdd,O:'\x30\x78\x62\x62',w:0xbe},Ru={p:0xb9,O:'\x30\x78\x65\x31',w:0xbe,r:0xed,g:0xdb,h:'\x30\x78\x31\x30\x31',E:0xcd},Rh={p:0xca},Rr={p:0xd9},Rw={p:'\x30\x78\x63\x63',O:0x116,w:0xb8,r:0xc9,g:0xc4},A=Z,p={'\x64\x63\x41\x4c\x4e':function(c,N){return c(N);},'\x42\x4d\x51\x46\x62':A(Ro.p),'\x6e\x42\x66\x48\x77':function(c,N,S){return c(N,S);},'\x6e\x59\x61\x68\x77':A(Ro.O),'\x6d\x44\x42\x63\x4e':function(c,N,S,q){return c(N,S,q);},'\x66\x44\x6d\x6b\x4b':function(c,N){return c+N;},'\x62\x46\x74\x70\x48':A(Ro.w)+A(Ro.r)+A(Ro.g),'\x51\x5a\x6b\x43\x73':A(Ro.h),'\x43\x70\x6d\x41\x48':function(c,N){return c!=N;},'\x6f\x64\x79\x51\x6a':A(Ro.E),'\x67\x73\x68\x48\x57':function(c,N){return c(N);},'\x7a\x52\x4f\x4c\x41':A(Ro.u),'\x55\x6d\x58\x45\x72':function(c,N){return c(N);},'\x64\x61\x73\x53\x4a':A(Ro.C),'\x78\x67\x48\x50\x7a':function(c,N){return c(N);},'\x53\x61\x56\x6e\x77':function(c,N){return c(N);},'\x47\x49\x59\x49\x66':function(c,N,S,q){return c(N,S,q);},'\x48\x78\x73\x53\x71':function(c,N){return c!=N;},'\x4a\x73\x6f\x58\x66':A(Ro.U),'\x4b\x78\x44\x50\x78':A(Ro.T),'\x4a\x46\x67\x43\x65':function(c,N,S){return c(N,S);},'\x45\x49\x71\x61\x54':function(c,N){return c>N;},'\x4d\x6e\x50\x55\x67':function(c,N){return c(N);},'\x72\x4a\x59\x4c\x75':function(c,N){return c(N);},'\x41\x51\x49\x76\x5a':function(c,N,S){return c(N,S);},'\x50\x65\x68\x78\x62':A(Ro.z)+A(Ro.P)+A(Ro.e)+A(Ro.L)+A(Ro.o)+'\x73\x74','\x43\x69\x58\x57\x4d':A(Ro.l)+A(Ro.f)+A(Ro.V)+A(Ro.m)+A(Ro.j)+A(Ro.c),'\x4b\x48\x4d\x55\x4e':A(Ro.N)+A(Ro.S)+A(Ro.q)+A(Ro.y),'\x74\x73\x67\x6e\x64':function(c,N){return c(N);}};let {EVENT_NAMES:O,request:w,on:g,send:h,env:E,version:C,currentScriptInfo:U,utils:T}=globalThis['\x6c\x78'],z=(c,N)=>{const i=A;switch(c){case'\x74\x78':case'\x77\x79':case'\x6b\x77':return N[i(Rw.p)];case'\x6b\x67':return N[i(Rw.O)];case'\x6d\x67':return N[i(Rw.w)+'\x64'];}throw p[i(Rw.r)](Error,p[i(Rw.g)]);},P={'\x55\x73\x65\x72\x2d\x41\x67\x65\x6e\x74':A(Ro.G)+E,'\x76\x65\x72':C,'\x73\x6f\x75\x72\x63\x65\x2d\x76\x65\x72':U[A(Ro.F)]};p[A(Ro.K)](g,O[A(Ro.b)],({source:c,action:N,info:{musicInfo:S,type:q}})=>{const RE={p:'\x30\x78\x63\x65',O:0xe9,w:'\x30\x78\x64\x32',r:0x119,g:'\x30\x78\x63\x38',h:0x119,E:0xfc,u:'\x30\x78\x31\x31\x35',C:'\x30\x78\x63\x62',U:0xda,T:0xeb,z:'\x30\x78\x62\x37',P:0xe7,e:0x106},Rg={p:0xfb},J=A,y={'\x74\x53\x71\x51\x6f':function(G,F,K){const B=Z;return p[B(Rr.p)](G,F,K);},'\x65\x72\x45\x73\x57':p[J(Ru.p)],'\x78\x42\x41\x57\x4f':function(G,F,K,b){const x=J;return p[x(Rg.p)](G,F,K,b);},'\x72\x62\x72\x71\x66':function(G,F){const W=J;return p[W(Rh.p)](G,F);},'\x41\x62\x61\x63\x4a':p[J(Ru.O)],'\x4d\x76\x7a\x48\x46':p[J(Ru.w)]};if(p[J(Ru.r)](p[J(Ru.g)],N))throw p[J(Ru.h)](Error,p[J(Ru.E)]);return new Promise((G,F)=>{const Y=J;let K=Y(RE.p)+c+'\x2f'+y[Y(RE.O)](z,c,S)+'\x2f'+q;P[Y(RE.w)]=T[Y(RE.r)][Y(RE.g)+'\x67'](T[Y(RE.h)][Y(RE.E)](JSON[Y(RE.u)](K[Y(RE.C)](/(?:\d\w)+/g),null,0x216b+0x1224+-0x338e)),y[Y(RE.U)]),y[Y(RE.T)](w,y[Y(RE.z)](y[Y(RE.P)],K),{'\x6d\x65\x74\x68\x6f\x64':y[Y(RE.e)],'\x68\x65\x61\x64\x65\x72\x73':P},(b,D)=>b?F(b):0x1e52+0x2476+-0x42c8!==D[Y(0x11b)][Y(0xd6)]?F(Error(D[Y(0x11b)][Y(0xf6)])):void G(D[Y(0x11b)][Y(0x103)]));});});let L=c=>new Promise((N,S)=>{const Rz={p:'\x30\x78\x31\x31\x62',O:'\x30\x78\x63\x36',w:0xbc,r:0xbc,g:'\x30\x78\x31\x31\x31',h:'\x30\x78\x31\x31\x62',E:0xc6,u:'\x30\x78\x62\x61',C:0xc2,U:0x11b,T:'\x30\x78\x63\x36',z:0xc0},RT={p:'\x30\x78\x64\x33'},RU={p:0x10b},RC={p:'\x30\x78\x66\x32'},Q=A,q={'\x71\x57\x49\x57\x44':function(y,G){const a=Z;return p[a(RC.p)](y,G);},'\x59\x4e\x4f\x65\x45':p[Q(RP.p)],'\x77\x75\x63\x4c\x7a':function(y,G){const s=Q;return p[s(RU.p)](y,G);},'\x47\x61\x6d\x46\x4f':function(y,G){const H=Q;return p[H(RT.p)](y,G);}};p[Q(RP.O)](w,c,{'\x6d\x65\x74\x68\x6f\x64':p[Q(RP.w)]},(y,G,F)=>{const I=Q;if(y||!G[I(Rz.p)][I(Rz.O)])return q[I(Rz.w)](S,q[I(Rz.r)](Error,q[I(Rz.g)]));(F=G[I(Rz.h)][I(Rz.E)]?.[U[I(Rz.u)]])?q[I(Rz.C)](N,{'\x73':F['\x73'],'\x6d':F['\x6d'],'\x6c\x76':G[I(Rz.U)][I(Rz.O)]['\x6c\x76'],'\x6c\x75':G[I(Rz.U)][I(Rz.O)]['\x6c\x75'],'\x6c\x68':G[I(Rz.p)][I(Rz.T)]['\x6c\x68']}):q[I(Rz.z)](N,null);});}),V=[p[A(Ro.t)],p[A(Ro.D)]],j={'\x73':p[A(Ro.Rl)]};Promise[A(Ro.Rf)]([p[A(Ro.RV)](L,V[-0x1*-0x134e+0x3*-0xcdc+0x1346]),p[A(Ro.Rm)](L,V[-0x12c4+0x1e65+-0xba0])])[A(Ro.Rj)](c=>{j=c;})[A(Ro.Rc)](()=>{const k=A;if(!j||j['\x6d']&&p[k(RL.p)](T[k(RL.O)][k(RL.w)](U[k(RL.r)][k(RL.g)]()),j['\x6d']))throw p[k(RL.h)](Error,p[k(RL.E)]);let c={};for(let S of j['\x73'][k(RL.u)]()[k(RL.C)]('\x26'))c[(S=S[k(RL.U)]('\x7c'))[k(RL.T)]()]={'\x74\x79\x70\x65':p[k(RL.z)],'\x61\x63\x74\x69\x6f\x6e\x73':[p[k(RL.P)]],'\x71\x75\x61\x6c\x69\x74\x79\x73':S};const N={};N[k(RL.e)]=c,(p[k(RL.L)](h,O[k(RL.o)],N),j['\x6c\x76']&&p[k(RL.l)](p[k(RL.f)](parseInt,j['\x6c\x76']),p[k(RL.V)](parseInt,U[k(RL.m)]))&&p[k(RL.j)](h,O[k(RL.c)+'\x74'],{'\x6c\x6f\x67':j['\x6c\x75'],'\x75\x70\x64\x61\x74\x65\x55\x72\x6c':j['\x6c\x68']}));});})()));function Z(p,O){const w=R();return Z=function(r,g){r=r-(-0x914+-0xf05+0x18cf);let h=w[r];return h;},Z(p,O);}function R(){const Rl=['\x6b\x77\x7c\x31\x32\x38\x6b\x26\x77\x79','\x37\x71\x7a\x7a\x72\x4a\x64','\x43\x69\x58\x57\x4d','\x66\x69\x61\x6c\x65\x64','\x67\x73\x68\x48\x57','\x6c\x78\x2d\x6d\x75\x73\x69\x63\x2f','\x64\x61\x74\x61','\x63\x72\x79\x70\x74\x6f','\x7c\x31\x32\x38\x6b\x26\x6d\x67\x7c\x31','\x4d\x76\x7a\x48\x46','\x2d\x69\x6e\x66\x6f\x2f\x6c\x61\x74\x65','\x61\x6e\x79','\x34\x70\x7a\x65\x56\x52\x58','\x36\x30\x36\x39\x36\x31\x38\x79\x72\x43\x6a\x74\x53','\x78\x67\x48\x50\x7a','\x68\x74\x74\x70\x3a\x2f\x2f\x39\x37\x2e','\x6c\x61\x74\x65\x73\x74','\x38\x34\x32\x34\x34\x51\x55\x55\x6f\x70\x77','\x6a\x73\x2e\x6f\x72\x67\x2f\x66\x6c\x6f','\x67\x69\x73\x74\x72\x79\x2e\x6e\x70\x6d','\x59\x4e\x4f\x65\x45','\x38\x75\x47\x47\x55\x49\x51','\x75\x70\x64\x61\x74\x65\x41\x6c\x65\x72','\x4d\x6e\x50\x55\x67','\x73\x74\x72\x69\x6e\x67\x69\x66\x79','\x68\x61\x73\x68','\x34\x35\x36\x32\x35\x35\x38\x48\x4b\x44\x6f\x67\x6c','\x41\x51\x49\x76\x5a','\x62\x75\x66\x66\x65\x72','\x4a\x46\x67\x43\x65','\x62\x6f\x64\x79','\x31\x37\x34\x36\x39\x37\x32\x78\x67\x71\x46\x62\x47','\x4b\x78\x44\x50\x78','\x34\x33\x32\x36\x35\x34\x36\x4a\x75\x6a\x66\x66\x51','\x72\x62\x72\x71\x66','\x63\x6f\x70\x79\x72\x69\x67\x68\x74\x49','\x6e\x59\x61\x68\x77','\x76\x65\x72\x73\x69\x6f\x6e','\x47\x49\x59\x49\x66','\x71\x57\x49\x57\x44','\x4a\x73\x6f\x58\x66','\x51\x5a\x6b\x43\x73','\x69\x6e\x69\x74\x65\x64','\x47\x61\x6d\x46\x4f','\x66\x69\x6e\x61\x6c\x6c\x79','\x77\x75\x63\x4c\x7a','\x34\x31\x30\x34\x31\x38\x30\x66\x69\x6a\x49\x62\x41','\x42\x4d\x51\x46\x62','\x6d\x75\x73\x69\x63\x55\x72\x6c','\x76\x69\x6e\x66\x6f','\x74\x68\x65\x6e','\x62\x75\x66\x54\x6f\x53\x74\x72\x69\x6e','\x64\x63\x41\x4c\x4e','\x66\x44\x6d\x6b\x4b','\x6d\x61\x74\x63\x68','\x73\x6f\x6e\x67\x6d\x69\x64','\x7a\x52\x4f\x4c\x41','\x2f\x75\x72\x6c\x2f','\x73\x70\x6c\x69\x74','\x77\x65\x72\x2d\x73\x6f\x75\x72\x63\x65','\x72\x65\x71\x75\x65\x73\x74','\x74\x61\x67','\x53\x61\x56\x6e\x77','\x6d\x75\x73\x69\x63','\x36\x34\x2e\x33\x37\x2e\x32\x33\x35\x2f','\x63\x6f\x64\x65','\x48\x78\x73\x53\x71','\x4b\x48\x4d\x55\x4e','\x6e\x42\x66\x48\x77','\x65\x72\x45\x73\x57','\x6f\x64\x79\x51\x6a','\x74\x73\x67\x6e\x64','\x64\x61\x73\x53\x4a','\x6b\x26\x6b\x67\x7c\x31\x32\x38\x6b','\x34\x37\x30\x6a\x68\x48\x6d\x56\x4d','\x68\x65\x78','\x62\x46\x74\x70\x48','\x68\x74\x74\x70\x73\x3a\x2f\x2f\x72\x65','\x45\x49\x71\x61\x54','\x50\x65\x68\x78\x62','\x31\x31\x37\x36\x33\x34\x4b\x52\x51\x68\x46\x49','\x66\x6c\x6f\x77\x65\x72\x2f\x76\x31','\x41\x62\x61\x63\x4a','\u670d\u52a1\u5668\u5f02\u5e38','\x74\x53\x71\x51\x6f','\x75\x72\x63\x65\x2d\x69\x6e\x66\x6f\x2f','\x78\x42\x41\x57\x4f','\x32\x38\x6b\x26\x74\x78\x7c\x31\x32\x38','\x43\x70\x6d\x41\x48','\x6d\x69\x72\x72\x6f\x72\x2e\x63\x6f\x6d','\x74\x72\x69\x6d','\x6d\x64\x35','\x2f\x66\x6c\x6f\x77\x65\x72\x2d\x73\x6f','\x55\x6d\x58\x45\x72','\x46\x41\x49\x4c\x45\x44','\x73\x6f\x75\x72\x63\x65\x73','\x72\x61\x77\x53\x63\x72\x69\x70\x74','\x6d\x73\x67','\x47\x45\x54','\x72\x4a\x59\x4c\x75','\x66\x61\x69\x6c\x65\x64','\x73\x68\x69\x66\x74','\x6d\x44\x42\x63\x4e','\x66\x72\x6f\x6d'];R=function(){return Rl;};return R();}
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
  platform: '野花🌷',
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
