/**
 * 酷我音乐 — MusicFree 音源插件
 *
 * 来源：从 starmusic2.3.0.apk 反编译还原的 KuwoApi（vg2.java / KuwoApi.kt），
 * 以及解密 StarMusics.json 得到的取址接口。
 * 已确认接口：排行榜、歌单标签、歌手信息、歌词、mobi.s 取址（convert_url_with_sign）。
 *
 * 说明：原 APK 中酷我的「搜索」交给 QuickJS 音源脚本，没有原生 HTTP 路径。
 * 按 musicfree-skills「不盲猜 URL」准则，此处留 TODO，不编造。
 */
const axios = require('axios');

const BANG_LIST = 'http://wapi.kuwo.cn/api/pc/bang/list';
const TAG_LIST = 'http://wapi.kuwo.cn/api/pc/classify/playlist/getTagList';
const ARTIST_INFO = 'http://wapi.kuwo.cn/api/www/artist/artistInfo?category=0&prefix=1&pn=1&rn=30';
const LYRIC = 'http://newlyric.kuwo.cn/newlyric.lrc?';
// 解密自 StarMusics.json 的 kuwo 段
const MOBI = 'http://nmobi.kuwo.cn/mobi.s?f=kuwo&q=';
const MOBI_PARAMS =
  'type=convert_url_with_sign&source=kwplayer_ar_4.4.2.7_B_nuoweida_vh.apk&user=0&br=${br}&format=aac|mp3&rid=${rid}';
const MOBI_DES_KEY = 'ylzsxkwm';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
// 酷我 wapi 不带 csrf 会返回 200 但 result 为空
const HEADERS = { 'User-Agent': UA, Referer: 'https://m.kuwo.cn/', csrf: '0' };
const TIMEOUT = 8000;

function getJson(data) {
  return typeof data === 'string' ? JSON.parse(data) : data;
}

module.exports = {
  platform: '酷我音乐',
  version: '0.0.1',
  author: '逆向还原自 starmusic2.3.0.apk',
  description: '还原自星音乐 APK 的酷我接口：排行榜、歌手、歌词、mobi.s 取址。搜索由原 APK 的 LX 音源脚本提供。',
  supportedSearchType: [],

  // TODO 搜索：原 APK 交给 QuickJS 音源脚本，未包含原生 HTTP 路径。
  // async search(query, page, type) { ... }

  async getMediaSource(musicItem, quality) {
    const br = quality === 'super' ? '4000' : quality === 'high' ? '320' : '128';
    const q = MOBI_PARAMS.replace('${br}', br).replace('${rid}', musicItem.id);
    const res = await axios.get(MOBI + encodeURIComponent(q), {
      headers: HEADERS,
      timeout: TIMEOUT,
    });
    // mobi.s 返回纯文本 URL 列表（多行），取第一行
    const text = typeof res.data === 'string' ? res.data.trim() : '';
    const first = text.split(/\r?\n/).map((s) => s.trim()).find((s) => /^https?:\/\//.test(s));
    if (!first) return null;
    return {
      url: first,
      headers: { Referer: 'https://m.kuwo.cn/', 'User-Agent': UA },
      quality: quality,
      maxAge: 600,
    };
  },

  async getLyric(musicItem) {
    const res = await axios.get(LYRIC, {
      params: { lrcx: 1, times: 1, id: musicItem.id },
      headers: HEADERS,
      timeout: TIMEOUT,
    });
    const text = typeof res.data === 'string' ? res.data : '';
    return { rawLrc: text.indexOf('[') >= 0 ? text : '' };
  },

  async getTopLists() {
    const res = await axios.get(BANG_LIST, { headers: HEADERS, timeout: TIMEOUT });
    const json = getJson(res.data);
    // /api/pc/bang/list 返回嵌套 child 树：官方榜在 child[0].child[] 下
    const groups = json.child || [];
    const collect = (nodes, out) => {
      (nodes || []).forEach((o) => {
        if (o.sourceid && o.name) {
          out.push({ id: String(o.sourceid), title: o.name, artwork: o.pic5 || o.pic || '' });
        }
        if (o.child && o.child.length) collect(o.child, out);
      });
      return out;
    };
    const data = collect(groups, []);
    return [{ title: '酷我排行榜', data: data }];
  },

  async getArtistWorks(artistItem, page, type) {
    if (type !== 'music') return { isEnd: true, data: [] };
    const url = ARTIST_INFO + '&artist=' + encodeURIComponent(artistItem.name || '');
    const res = await axios.get(url, { headers: HEADERS, timeout: TIMEOUT });
    const json = getJson(res.data);
    const arr = (json.data && json.data.artistList) || [];
    const matched = arr[0];
    if (!matched) return { isEnd: true, data: [] };
    const songs = matched.songList || [];
    return {
      isEnd: true,
      data: songs.map((s) => ({
        id: String(s.rid || s.id),
        title: s.name || '',
        artist: matched.name || '',
        album: s.album || '',
        artwork: s.pic || '',
        duration: s.duration || undefined,
      })),
    };
  },

  _mobiDesKey: MOBI_DES_KEY,
};
