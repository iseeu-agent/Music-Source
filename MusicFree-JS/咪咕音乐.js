/**
 * 咪咕音乐 — MusicFree 音源插件
 *
 * 来源：从 starmusic2.3.0.apk 反编译还原的 MgApi（o93.java / MgApi.kt）。
 * 已确认接口：排行榜、歌单广场标签、分享短链解析。
 *
 * 说明：原 APK 中咪咕的「搜索」与「取址」交给 QuickJS 音源脚本，
 * 没有原生 HTTP 路径。按 musicfree-skills「不盲猜 URL」准则，此处留 TODO。
 */
const axios = require('axios');

const BASE = 'https://app.c.nf.migu.cn';
const RANK_INDEX = BASE + '/pc/bmw/rank/rank-index/v1.0';
const PLAZA_TAGS = BASE + '/pc/v1.0/template/musiclistplaza-taglist/release';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
// 咪咕网关靠 channel 区分端，缺了会返回 -500
const HEADERS = { 'User-Agent': UA, Referer: 'https://music.migu.cn/v3', channel: '014021' };
const TIMEOUT = 8000;

function getJson(data) {
  return typeof data === 'string' ? JSON.parse(data) : data;
}

module.exports = {
  platform: '咪咕音乐',
  version: '0.0.1',
  author: '逆向还原自 starmusic2.3.0.apk',
  description: '还原自星音乐 APK 的咪咕接口：排行榜、歌单标签、分享链接导入。搜索与取址由原 APK 的 LX 音源脚本提供。',
  supportedSearchType: [],

  // TODO 搜索：原 APK 交给 QuickJS 音源脚本，未包含原生 HTTP 路径。
  // async search(query, page, type) { ... }

  // TODO 取址：原 APK 交给 QuickJS 音源脚本 / qing-gateway 网关。
  // async getMediaSource(musicItem, quality) { ... }

  async getTopLists() {
    const res = await axios.get(RANK_INDEX, { headers: HEADERS, timeout: TIMEOUT });
    const json = getJson(res.data);
    // /pc/bmw/rank/rank-index/v1.0 返回 data.contents[].contents[] 嵌套结构
    const sections = (json.data && json.data.contents) || [];
    const arr = [];
    sections.forEach((sec) => {
      (sec.contents || []).forEach((o) => {
        if (o.rankId) {
          arr.push({
            id: String(o.rankId),
            title: o.rankName || '',
            artwork: o.imageUrl || '',
          });
        }
      });
    });
    return [{ title: '咪咕排行榜', data: arr }];
  },

  async getRecommendPlaylistTags() {
    const res = await axios.get(PLAZA_TAGS, { headers: HEADERS, timeout: TIMEOUT });
    const json = getJson(res.data);
    const arr = (json.data && json.data.tagList) || [];
    return {
      data: [
        {
          title: '歌单分类',
          data: arr.map((o) => ({ id: String(o.tagId || o.tagName), title: o.tagName || '' })),
        },
      ],
    };
  },

  async importPlaylist(urlLike) {
    const res = await axios.get(urlLike, { headers: HEADERS, timeout: TIMEOUT });
    const text = typeof res.data === 'string' ? res.data : '';
    const match = /playlist\/(\d+)/.exec(text);
    if (!match) throw new Error('无法从链接解析咪咕歌单 ID');
    return [{ id: match[1], platform: '咪咕音乐' }];
  },
};
