/**
 * QQ 音乐 — MusicFree 音源插件
 *
 * 来源：从 starmusic2.3.0.apk 反编译还原的 QqApi（yc4.java / QqApi.kt）。
 * 接口均来自 APK 已确认实现：
 *   - 搜索：c.y.qq.com/soso/fcgi-bin/client_music_search_songlist
 *   - 取址：u.y.qq.com/cgi-bin/musicu.fcg（vkey.GetVkeyServer / CgiGetVkey）
 *   - 歌词：u.y.qq.com/cgi-bin/musicu.fcg（PlayLyricInfo / GetPlayLyricInfo）
 */
const axios = require('axios');
const CryptoJS = require('crypto-js');

const SEARCH = 'http://c.y.qq.com/soso/fcgi-bin/client_music_search_songlist';
const MUSICU = 'https://u.y.qq.com/cgi-bin/musicu.fcg';
const COVER = 'https://y.gtimg.cn/music/photo_new/T002R500x500M000';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const HEADERS = { 'User-Agent': UA, Referer: 'https://y.qq.com/' };
const TIMEOUT = 8000;

function enc(s) {
  return encodeURIComponent(s);
}

function b64Decode(s) {
  return CryptoJS.enc.Base64.parse(s).toString(CryptoJS.enc.Utf8);
}

function parseSong(o) {
  const mid = o.songmid;
  if (!mid) return null;
  const singers = (o.singer || []).map((s) => s.name).join(' / ');
  return {
    id: String(mid),
    title: o.songname || '',
    artist: singers,
    album: o.albumname || '',
    artwork: o.albummid ? COVER + o.albummid + '.jpg' : '',
    duration: o.interval || undefined,
  };
}

const PREFIX = { low: 'C400', standard: 'C400', high: 'M800', super: 'F000' };

module.exports = {
  platform: 'QQ音乐',
  version: '0.0.1',
  author: '逆向还原自 starmusic2.3.0.apk',
  description: '还原自星音乐 APK 的 QQ 音乐接口，支持搜索、vkey 取址、歌词。',
  supportedSearchType: ['music'],
  userVariables: [
    { key: 'guid', name: '设备 GUID', hint: '可选。vkey 网关的 guid，默认 10000；若取址被风控可填真实值。' },
  ],

  async search(query, page, type) {
    if (type !== 'music') return { isEnd: true, data: [] };
    const limit = 30;
    const url = SEARCH + '?page_no=' + (page - 1) + '&num_per_page=' + limit + '&query=' + enc(query) + '&format=json';
    const res = await axios.get(url, { headers: HEADERS, timeout: TIMEOUT });
    const json = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
    const list = ((json.data && json.data.song && json.data.song.list) || []);
    const data = list.map(parseSong).filter(Boolean);
    return { isEnd: list.length < limit, data: data };
  },

  async getMediaSource(musicItem, quality) {
    const vars = env && env.getUserVariables ? env.getUserVariables() : {};
    const guid = vars.guid || '10000';
    const prefix = PREFIX[quality] || 'M800';
    const payload = {
      req_0: {
        module: 'vkey.GetVkeyServer',
        method: 'CgiGetVkey',
        param: {
          guid: guid,
          songmid: [musicItem.id],
          songtype: [0],
          uin: '0',
          loginflag: 1,
          platform: '20',
          filename: [prefix + musicItem.id + musicItem.id + '.mp3'],
        },
      },
    };
    const res = await axios.get(MUSICU + '?data=' + enc(JSON.stringify(payload)) + '&format=json', {
      headers: HEADERS,
      timeout: TIMEOUT,
    });
    const json = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
    const req0 = json.req_0 && json.req_0.data;
    const info = (req0 && req0.midurlinfo && req0.midurlinfo[0]) || {};
    if (!info.purl) return null;
    const sip = (req0.sip && req0.sip[0]) || '';
    return {
      url: sip + info.purl,
      headers: { Referer: 'https://y.qq.com/', 'User-Agent': UA },
      quality: quality,
      maxAge: 600,
    };
  },

  async getLyric(musicItem) {
    const payload = {
      req_0: {
        module: 'music.musichallSong.PlayLyricInfo',
        method: 'GetPlayLyricInfo',
        param: { songMID: musicItem.id, songID: 0 },
      },
    };
    const res = await axios.get(MUSICU + '?data=' + enc(JSON.stringify(payload)) + '&format=json', {
      headers: HEADERS,
      timeout: TIMEOUT,
    });
    const json = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
    const data = (json.req_0 && json.req_0.data) || {};
    const raw = data.lyric || '';
    const trans = data.trans || '';
    return {
      rawLrc: raw ? b64Decode(raw) : '',
      translation: trans ? b64Decode(trans) : '',
    };
  },
};
