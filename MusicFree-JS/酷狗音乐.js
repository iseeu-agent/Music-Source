/**
 * 酷狗音乐 — MusicFree 音源插件
 *
 * 来源：从 starmusic2.3.0.apk 反编译还原的 KugouApi（ze2.java / KugouApi.kt）。
 * 已确认接口：kgSign 签名、排行榜、歌单详情、歌词（lyrics.kugou.com）。
 *
 * 说明：原 APK 中酷狗的「搜索」与「播放地址」没有原生 HTTP 实现，
 * 而是交给 QuickJS 音源脚本（墨澜 / 六音等 LX 音源）完成。
 * 按 musicfree-skills「不盲猜 URL」准则，此处不编造这两个接口，留 TODO。
 * 如需完整搜歌/取址能力，请在 MusicFree 中另外导入 LX 音源，或补齐
 * kgSign 参数排序规则与 trackercdn key 计算后再实现。
 */
const axios = require('axios');
const CryptoJS = require('crypto-js');

const KG_WEB_SIGN_KEY = 'NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt';
const KG_ANDROID_SIGN_KEY = 'OIlwieks28dk2k092lksi2UIkp';
const KG_PUBSONG_ORIGIN = 'https://pubsongscdn.kugou.com/v2/get_other_list_file/';
const RANK_LIST = 'http://mobilecdnbj.kugou.com/api/v3/rank/list?apiver=6&area_code=1';
const SPECIAL = 'http://www2.kugou.kugou.com/yueku/v9/special/getSpecial?is_smarty=1&';
const LYRIC_SEARCH = 'http://lyrics.kugou.com/search?ver=1&man=yes&client=pc&keyword=';
const LYRIC_DOWNLOAD = 'http://lyrics.kugou.com/download?ver=1&client=pc&id=';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
const HEADERS = { 'User-Agent': UA, Referer: 'https://www.kugou.com/' };
const TIMEOUT = 8000;

function md5(text) {
  return CryptoJS.MD5(text).toString();
}

function signWith(params, secret) {
  return md5(secret + params + secret);
}

function kgSign(params) {
  return signWith(params, KG_WEB_SIGN_KEY);
}

function kgSignAndroid(params) {
  return signWith(params, KG_ANDROID_SIGN_KEY);
}

function b64Decode(s) {
  return CryptoJS.enc.Base64.parse(s).toString(CryptoJS.enc.Utf8);
}

module.exports = {
  platform: '酷狗音乐',
  version: '0.0.1',
  author: '逆向还原自 starmusic2.3.0.apk',
  description: '还原自星音乐 APK 的酷狗接口：排行榜、歌单详情、歌词。搜索与取址由原 APK 的 LX 音源脚本提供。',
  supportedSearchType: [],

  // TODO 搜索：原 APK 交给 QuickJS 音源脚本，未包含原生 HTTP 路径。
  // async search(query, page, type) { ... }

  // TODO 取址：需补齐 kgSign 参数排序规则与 trackercdn key 计算。
  // async getMediaSource(musicItem, quality) { ... }

  async getLyric(musicItem) {
    const keyword = encodeURIComponent(musicItem.title || '');
    const duration = musicItem.duration || '';
    const searchText = await axios.get(
      LYRIC_SEARCH + keyword + '&duration=' + duration,
      { headers: HEADERS, timeout: TIMEOUT }
    );
    const sJson = typeof searchText.data === 'string' ? JSON.parse(searchText.data) : searchText.data;
    const candidates = sJson.candidates || [];
    const first = candidates[0];
    if (!first || !first.id) return { rawLrc: '' };
    const dl = await axios.get(
      LYRIC_DOWNLOAD + first.id + '&accesskey=' + first.accesskey + '&fmt=lrc&charset=utf8',
      { headers: HEADERS, timeout: TIMEOUT }
    );
    const dJson = typeof dl.data === 'string' ? JSON.parse(dl.data) : dl.data;
    const content = dJson.content || '';
    return { rawLrc: content ? b64Decode(content) : '' };
  },

  async getTopLists() {
    const res = await axios.get(RANK_LIST, { headers: HEADERS, timeout: TIMEOUT });
    const json = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
    const info = (json.data && json.data.info) || [];
    return [
      {
        title: '酷狗排行榜',
        data: info.map((o) => ({
          id: String(o.rankid),
          title: o.rankname || '',
          artwork: (o.imgurl || '').replace('{size}', '400'),
        })),
      },
    ];
  },

  async getPlaylistInfo(playlistItem, page) {
    const pageSize = 30;
    const url = SPECIAL + 'specialid=' + playlistItem.id + '&page=' + page + '&pagesize=' + pageSize;
    const res = await axios.get(url, { headers: HEADERS, timeout: TIMEOUT });
    const json = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
    const list = (json.data && json.data.songlist) || [];
    const musicList = list.map((o) => ({
      id: String(o.hash),
      title: o.songname || '',
      artist: o.singername || '',
      duration: o.duration || undefined,
      artwork: o.album_id ? KG_PUBSONG_ORIGIN + o.album_id : '',
    }));
    return { isEnd: list.length < pageSize, musicList: musicList };
  },

  // 保留签名函数供后续补齐取址/搜索接口时复用
  _kgSign: kgSign,
  _kgSignAndroid: kgSignAndroid,
};
