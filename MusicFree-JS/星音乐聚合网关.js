/**
 * 星音乐聚合网关 — MusicFree 音源插件
 *
 * 来源：解密 starmusic2.3.0.apk 内 StarMusics.json 的 resolve 段（qing-gateway），
 * 并还原 wc4.g / id.o / vc4 的签名与取址链路。
 *
 * 流程：
 *   1. POST {endpoint}/v1/gateway/ticket  body="{}"  →  {"ticket", "expiresAt"}
 *   2. POST {endpoint}/v1/music/resolve-url  body={"source","rid","level"}
 *   3. 两次请求都带 HMAC-SHA256 签名：
 *        signStr = "${appId}\n${ts}\n${nonce}\n${method}\n${path}\n${bodyHash}"
 *        bodyHash = hex(SHA256(body))
 *        sign = hex(HmacSHA256(signStr, secret))
 *   4. 响应取 data.url
 *
 * 注意：secret 属于 APK 内的私有网关凭证，按约定不硬编码，
 * 请在 MusicFree「插件设置」里填入 userVariables 的 secret 后使用。
 */
const axios = require('axios');
const CryptoJS = require('crypto-js');

const ENDPOINT = 'https://musicserver.haitangw.cc';
const APP_ID = 'qingmusic-android';
const APP_VERSION = '1.4.0';
const TICKET_PATH = '/v1/gateway/ticket';
const RESOLVE_PATH = '/v1/music/resolve-url';
const TIMEOUT = 15000;

const SOURCE_MAP = {
  qq: 'qq',
  kugou: 'kg',
  wyy: 'wy',
  mg: 'mg',
  qishui: 'qs',
  kuwo: 'kw',
};
const LEVELS = {
  wy: ['standard', 'exhigh', 'lossless', 'hires'],
  qq: ['standard', 'exhigh', 'lossless'],
  kg: ['standard', 'exhigh', 'lossless'],
  kw: ['standard', 'exhigh', 'lossless'],
  mg: ['standard'],
  qs: ['standard', 'exhigh', 'lossless'],
};

function hex(wordArray) {
  return CryptoJS.enc.Hex.stringify(wordArray);
}

function randomHex(bytes) {
  const words = [];
  for (let i = 0; i < bytes; i += 4) {
    words.push(Math.floor(Math.random() * 0x100000000));
  }
  return hex(CryptoJS.lib.WordArray.create(words, bytes));
}

function buildHeaders(secret, method, path, body, deviceId) {
  const ts = String(Date.now());
  const nonce = randomHex(16);
  const bodyHash = hex(CryptoJS.SHA256(body));
  const signStr =
    APP_ID + '\n' + ts + '\n' + nonce + '\n' + method.toUpperCase() + '\n' + path + '\n' + bodyHash;
  const sign = hex(CryptoJS.HmacSHA256(signStr, secret));
  return {
    'x-qing-app-id': APP_ID,
    'x-qing-app-version': APP_VERSION,
    'x-qing-device-id': deviceId,
    'x-qing-ts': ts,
    'x-qing-nonce': nonce,
    'x-qing-sign': sign,
    'Content-Type': 'application/json',
  };
}

function getConfig() {
  const vars = env && env.getUserVariables ? env.getUserVariables() : {};
  return {
    secret: vars.secret || '',
    deviceId: vars.deviceId || ('qingmusic-android-' + randomHex(8)),
    endpoint: vars.endpoint || ENDPOINT,
  };
}

let cachedTicket = { value: '', expiresAt: 0 };

async function fetchTicket(cfg) {
  if (cachedTicket.value && cachedTicket.expiresAt > Date.now()) return cachedTicket.value;
  const body = '{}';
  const headers = buildHeaders(cfg.secret, 'POST', TICKET_PATH, body, cfg.deviceId);
  const res = await axios.post(cfg.endpoint + TICKET_PATH, body, { headers: headers, timeout: TIMEOUT });
  const json = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
  if (!json.ticket) throw new Error('ticket 为空');
  cachedTicket = {
    value: json.ticket,
    expiresAt: json.expiresAt > Date.now() ? json.expiresAt : Date.now() + 43200000,
  };
  return cachedTicket.value;
}

async function resolve(source, rid, level) {
  const cfg = getConfig();
  if (!cfg.secret) throw new Error('请先在插件设置中填写 secret（userVariables）');
  const mapped = SOURCE_MAP[source] || source;
  const ticket = await fetchTicket(cfg);
  const body = JSON.stringify({ source: mapped, rid: String(rid), level: level });
  const headers = buildHeaders(cfg.secret, 'POST', RESOLVE_PATH, body, ticket);
  const res = await axios.post(cfg.endpoint + RESOLVE_PATH, body, { headers: headers, timeout: TIMEOUT });
  if (res.status === 401 || res.status === 403) {
    cachedTicket = { value: '', expiresAt: 0 };
  }
  const json = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
  const url = json.data && json.data.url;
  if (!url) throw new Error('网关未返回播放地址: ' + JSON.stringify(json));
  return url;
}

module.exports = {
  platform: '星音乐聚合网关',
  version: '0.0.1',
  author: '逆向还原自 starmusic2.3.0.apk',
  description: '还原 APK 内 qing-gateway 签名取址链路（ticket + HMAC-SHA256 + resolve-url），需填写 secret。',
  supportedSearchType: [],
  userVariables: [
    { key: 'secret', name: '网关 secret', hint: '必填。来自 APK 内 StarMusics.json 的 resolve.secret，请自行填写。' },
    { key: 'deviceId', name: '设备 ID', hint: '可选。前缀 qingmusic-android-，留空则每次随机生成。' },
    { key: 'endpoint', name: '网关地址', hint: '可选。默认 https://musicserver.haitangw.cc' },
  ],

  async getMediaSource(musicItem, quality) {
    const source = musicItem.source || 'wyy';
    const rid = musicItem.rid || musicItem.id;
    const list = LEVELS[SOURCE_MAP[source] || source] || ['standard'];
    const level = quality === 'super' ? list[list.length - 1] : quality === 'high' ? (list[2] || list[list.length - 1]) : list[0];
    const url = await resolve(source, rid, level);
    return { url: url, quality: quality, maxAge: 600 };
  },

  async importMusicItem(urlLike) {
    // 支持形如 "source:rid" 或 JSON 的导入
    const m = /^(wyy|wy|qq|kugou|kg|kuwo|kw|mg|qishui|qs):(\d+|[A-Za-z0-9]+)$/.exec((urlLike || '').trim());
    if (!m) throw new Error('无法识别，格式应为 source:rid，如 wyy:5257138');
    return { id: m[2], platform: '星音乐聚合网关', source: m[1], rid: m[2], title: m[1] + ':' + m[2], artist: '' };
  },
};
