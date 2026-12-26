/**
 * 网易云音乐 — MusicFree 音源插件
 *
 * 来源：从 starmusic2.3.0.apk 反编译还原的 WyApi（jf6.java / WyApi.kt）。
 * 完整还原 weapi 加密：
 *   payload → AES/CBC/PKCS7(key1) → AES/CBC/PKCS7(secretKey) = params
 *   reverse(secretKey) → RSA(e=010001, n=MODULUS, NoPadding) → 256 位 hex = encSecKey
 * 所有接口与请求头均来自 APK 内已确认的实现，未猜测路径。
 */
const axios = require('axios');
const CryptoJS = require('crypto-js');
const bigInt = require('big-integer');
const qs = require('qs');

const BASE = 'https://music.163.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const HEADERS = {
  'User-Agent': UA,
  Referer: BASE + '/',
  // 原 APK 固定伪装成 PC 客户端，去掉会返回 -460
  Cookie: 'os=pc; appver=8.9.75',
};
const TIMEOUT = 8000;

const WEAPI_KEY1 = '0CoJUm6Qyw8W8jud';
const WEAPI_IV = '0102030405060708';
const WEAPI_MODULUS =
  '00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312ecbda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b424d813cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7';
const WEAPI_EXPONENT = '010001';
const WEAPI_CHARSET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

function aesEncrypt(text, key) {
  return CryptoJS.AES.encrypt(text, CryptoJS.enc.Utf8.parse(key), {
    iv: CryptoJS.enc.Utf8.parse(WEAPI_IV),
    mode: CryptoJS.mode.CBC,
    padding: CryptoJS.pad.Pkcs7,
  }).toString();
}

function rsaEncrypt(text) {
  const reversed = text.split('').reverse().join('');
  const hex = CryptoJS.enc.Utf8.parse(reversed).toString(CryptoJS.enc.Hex);
  return bigInt(hex, 16)
    .modPow(bigInt(WEAPI_EXPONENT, 16), bigInt(WEAPI_MODULUS, 16))
    .toString(16)
    .padStart(256, '0');
}

function randomKey() {
  let s = '';
  for (let i = 0; i < 16; i++) {
    s += WEAPI_CHARSET[Math.floor(Math.random() * WEAPI_CHARSET.length)];
  }
  return s;
}

function weapi(payload) {
  const secretKey = randomKey();
  const params = aesEncrypt(aesEncrypt(JSON.stringify(payload), WEAPI_KEY1), secretKey);
  return { params, encSecKey: rsaEncrypt(secretKey) };
}

async function postWeapi(path, payload) {
  const form = weapi(payload);
  const res = await axios.post(BASE + path, qs.stringify(form), {
    headers: Object.assign({ 'Content-Type': 'application/x-www-form-urlencoded' }, HEADERS),
    timeout: TIMEOUT,
  });
  return typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
}

async function getPlain(path, params) {
  const res = await axios.get(BASE + path, {
    params: params || {},
    headers: HEADERS,
    timeout: TIMEOUT,
  });
  return typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
}

function parseTrack(o) {
  if (!o || !o.id) return null;
  const artists = o.ar || o.artists || [];
  const artist = artists.map((a) => a.name).join(' / ');
  const al = o.al || o.album || {};
  const dt = o.dt || o.duration || 0;
  return {
    id: String(o.id),
    title: o.name || '',
    artist: artist,
    album: al.name || '',
    artwork: al.picUrl || '',
    duration: dt > 0 ? Math.round(dt / 1000) : undefined,
  };
}

const BR = { low: 128000, standard: 128000, high: 320000, super: 999000 };

module.exports = {
  platform: '网易云音乐',
  version: '0.0.1',
  author: '逆向还原自 starmusic2.3.0.apk',
  description: '还原自星音乐 APK 的网易云 weapi 加密链路，支持搜索、播放地址、歌词、歌单、排行榜。',
  supportedSearchType: ['music', 'playlist'],

  async search(query, page, type) {
    if (type === 'music') {
      const limit = 30;
      const json = await postWeapi('/weapi/search/get', {
        s: query,
        type: 1,
        limit: limit,
        offset: (page - 1) * limit,
        total: true,
        csrf_token: '',
      });
      const songs = (json.result && json.result.songs) || [];
      const data = songs.map(parseTrack).filter(Boolean);
      return { isEnd: songs.length < limit, data: data };
    }
    if (type === 'playlist') {
      const limit = 30;
      const json = await postWeapi('/weapi/cloudsearch/get/web', {
        s: query,
        type: 1000,
        limit: limit,
        offset: (page - 1) * limit,
        total: true,
        csrf_token: '',
      });
      const lists = (json.result && json.result.playlists) || [];
      const data = lists.map((p) => ({
        id: String(p.id),
        title: p.name || '',
        artist: (p.creator && p.creator.nickname) || '',
        artwork: p.coverImgUrl || '',
        description: p.description || '',
        worksNum: p.trackCount,
      }));
      return { isEnd: lists.length < limit, data: data };
    }
    return { isEnd: true, data: [] };
  },

  async getMediaSource(musicItem, quality) {
    const br = BR[quality] || 320000;
    const json = await postWeapi('/weapi/song/enhance/player/url', {
      ids: '[' + musicItem.id + ']',
      br: br,
      csrf_token: '',
    });
    const item = (json.data && json.data[0]) || {};
    if (!item.url) return null;
    return {
      url: item.url,
      headers: { Referer: BASE + '/', 'User-Agent': UA },
      quality: quality,
      size: item.size,
      maxAge: 600,
    };
  },

  async getLyric(musicItem) {
    // 歌词是明文接口，不是 weapi
    const res = await axios.get('http://interface3.music.163.com/api/song/lyric', {
      params: { id: musicItem.id, lv: -1, kv: -1, tv: -1 },
      headers: HEADERS,
      timeout: TIMEOUT,
    });
    const json = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
    return {
      rawLrc: (json.lrc && json.lrc.lyric) || '',
      translation: (json.tlyric && json.tlyric.lyric) || '',
    };
  },

  async getPlaylistInfo(playlistItem, page) {
    const json = await getPlain('/api/v6/playlist/detail', { id: playlistItem.id });
    const pl = json.playlist;
    if (!pl) return { isEnd: true, musicList: [] };
    const tracks = (pl.tracks || []).map(parseTrack).filter(Boolean);
    const extra = page === 1
      ? {
          playlistItem: {
            id: String(pl.id),
            title: pl.name,
            artist: (pl.creator && pl.creator.nickname) || '',
            artwork: pl.coverImgUrl || '',
            description: pl.description || '',
            worksNum: pl.trackCount,
          },
        }
      : {};
    return Object.assign({ isEnd: true, musicList: tracks }, extra);
  },

  async getTopLists() {
    const json = await getPlain('/api/toplist');
    const list = json.list || [];
    return [
      {
        title: '官方榜',
        data: list.map((o) => ({
          id: String(o.id),
          title: o.name,
          artwork: o.coverImgUrl || '',
          description: o.description || '',
        })),
      },
    ];
  },

  async getTopListDetail(topListItem, page) {
    return this.getPlaylistInfo(topListItem, page);
  },
};
