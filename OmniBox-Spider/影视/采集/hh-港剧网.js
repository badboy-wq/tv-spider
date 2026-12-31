// @name hh-港剧网
// @description 影视站：https://www.gangjuwang.tv/（www.gangjuw.tv 301 跳转），支持首页、分类、搜索、详情与直链播放
// @dependencies cheerio
// @version 1.0.0
// @downloadURL https://raw.githubusercontent.com/badboy-wq/tv-spider/master/OmniBox-Spider/%E5%BD%B1%E8%A7%86/%E9%87%87%E9%9B%86/hh-%E6%B8%AF%E5%89%A7%E7%BD%91.js

/**
 * 港剧网（zanpiancms / MacCMS HTML 模板）OmniBox 采集源
 *
 * - 站点：https://www.gangjuw.tv 会 301 跳到 https://www.gangjuwang.tv/，因此默认直接用跳转后的域名
 * - 列表：/type/{分类id}.html，翻页 /type/{分类id}-{页码}.html；条目为 ul.item li > a.video-pic（href=/content/{id}.html）
 * - 详情：/content/{id}.html；线路块 `.playlist`（线路名在 a.gico，剧集在 ul[id^=con_playlist_]），
 *         剧集链接形如 /play/{vodId}-{lineId}-{epId}.html
 * - 播放：/play/xxx.html 内联 `var player_aaaa={...}`，实测 encrypt=0 时 url 即 m3u8 直链（parse=0）
 * - 搜索：/search/-------------/?wd=关键词（服务端渲染，可直接解析列表）
 * - 图片：列表项用 data-original 懒加载属性，返回前已补全为绝对地址
 */

const OmniBox = require("omnibox_sdk");
const runner = require("spider_runner");
const cheerio = require("cheerio");

// ==================== 配置区域 ====================
const BASE_URL = (process.env.GANGJUW_HOST || "https://www.gangjuwang.tv").replace(/\/$/, "");
const UA =
    process.env.GANGJUW_UA ||
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";
const LOG_TAG = "gangjuw";
// 线路名兜底前缀（线路块里没有 a.gico 时使用）
const FALLBACK_LINE_PREFIX = "线路";
// ==================== 配置区域结束 ====================

function absUrl(raw) {
    const value = String(raw || "").trim();
    if (!value) {
        return "";
    }
    if (/^https?:\/\//i.test(value)) {
        return value;
    }
    if (value.startsWith("//")) {
        return `https:${value}`;
    }
    try {
        return new URL(value, `${BASE_URL}/`).toString();
    } catch (_) {
        return value;
    }
}

function toInt(value) {
    const num = parseInt(String(value === undefined || value === null ? "" : value), 10);
    return Number.isNaN(num) ? 0 : num;
}

function cleanTitle(text) {
    return String(text || "")
        .replace(/\s+/g, " ")
        .replace(/线上看$/, "")
        .replace(/在线观看$/, "")
        .trim();
}

function resolveFrom(context) {
    return (context && context.from) || "web";
}

/** 抓取 HTML */
async function fetchHtml(url) {
    const target = absUrl(url);
    OmniBox.log("info", `[${LOG_TAG}] 请求页面: ${target}`);
    const res = await OmniBox.request(target, {
        method: "GET",
        headers: {
            "User-Agent": UA,
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
            Referer: `${BASE_URL}/`,
        },
    });
    const body = String((res && (res.body || res.data)) || "");
    if (!res || res.statusCode !== 200) {
        throw new Error(`HTTP ${res && res.statusCode}: ${body.slice(0, 120)}`);
    }
    return body;
}

/** 列表页条目解析（首页 / 分类 / 搜索共用） */
function parseVodList(html) {
    const $ = cheerio.load(html);
    const result = [];
    const seen = new Set();
    $('a[href*="/content/"]').each((_, el) => {
        const $a = $(el);
        const href = String($a.attr("href") || "");
        const hit = href.match(/\/content\/(\d+)\.html/);
        if (!hit) {
            return;
        }
        const id = hit[1];
        if (seen.has(id)) {
            return;
        }
        seen.add(id);

        const li = $a.closest("li");
        const title =
            cleanTitle($a.attr("title")) ||
            cleanTitle(li.find("h5 a").attr("title")) ||
            cleanTitle(li.find("h5").text()) ||
            cleanTitle($a.text());
        const pic =
            $a.attr("data-original") ||
            $a.attr("data-src") ||
            li.find("img").attr("data-original") ||
            li.find("img").attr("src") ||
            "";
        const remark = (li.find(".note").first().text() || li.find(".text-bg-r").first().text() || "").trim();
        if (!title) {
            return;
        }
        result.push({
            vod_id: id,
            vod_name: title,
            vod_pic: absUrl(pic),
            type_id: "",
            type_name: "",
            vod_remarks: remark,
            vod_year: "",
        });
    });
    return result;
}

/** 首页导航分类解析（/type/{id}.html） */
function parseClasses(html) {
    const $ = cheerio.load(html);
    const seen = new Set();
    const classes = [];
    $('a[href^="/type/"]').each((_, el) => {
        const $a = $(el);
        const hit = String($a.attr("href") || "").match(/\/type\/(\d+)\.html/);
        if (!hit) {
            return;
        }
        const id = hit[1];
        const name = String($a.text() || "").replace(/\s+/g, "").trim();
        if (!id || !name || seen.has(id) || name.length > 8) {
            return;
        }
        seen.add(id);
        classes.push({ type_id: id, type_name: name });
    });
    return classes;
}

/** 分类分页地址 */
function categoryUrl(typeId, page) {
    const id = String(typeId || "").trim() || "1";
    return page <= 1 ? `${BASE_URL}/type/${id}.html` : `${BASE_URL}/type/${id}-${page}.html`;
}

/** 详情页线路与剧集解析：.playlist 块（线路名 a.gico + ul[id^=con_playlist_] 剧集） */
function parsePlaySources(html) {
    const $ = cheerio.load(html);
    const sources = [];
    $(".playlist").each((_, block) => {
        const $block = $(block);
        const label = String($block.find("a.gico").first().text() || "").replace(/\s+/g, "").trim();
        const episodes = [];
        $block.find("ul li a").each((idx, a) => {
            const $a = $(a);
            const href = String($a.attr("href") || "");
            if (!/\/play\//.test(href)) {
                return;
            }
            const name = String($a.text() || $a.attr("title") || "").replace(/\s+/g, " ").trim();
            episodes.push({
                name: name || `第${idx + 1}集`,
                playId: absUrl(href),
            });
        });
        if (episodes.length === 0) {
            return;
        }
        sources.push({
            name: label || `${FALLBACK_LINE_PREFIX}${sources.length + 1}`,
            episodes,
        });
    });
    return sources;
}

/** 播放页：解析内联 player_aaaa JSON，取真实播放地址 */
function extractPlayerUrl(html) {
    const jsonHit = html.match(/player_aaaa\s*=\s*(\{[\s\S]*?\})\s*(?:;|<\/script>)/);
    if (jsonHit) {
        try {
            const obj = JSON.parse(jsonHit[1]);
            const url = String((obj && obj.url) || "").trim();
            const encrypt = obj && obj.encrypt !== undefined ? String(obj.encrypt) : "0";
            if (url && (encrypt === "0" || encrypt === "false")) {
                return { url, encrypt };
            }
            // encrypt=1 属于 MacCMS 加密地址，本脚本不做解密，回退到页面里直接出现的 m3u8
            OmniBox.log("warn", `[${LOG_TAG}][play] player_aaaa.encrypt=${encrypt}，回退匹配页面 m3u8`);
        } catch (error) {
            OmniBox.log("warn", `[${LOG_TAG}][play] player_aaaa 解析失败: ${error.message}`);
        }
    }
    const m3u8 = html.match(/https?:\/\/[^"'\s\\]+\.m3u8[^"'\s\\]*/i);
    return { url: m3u8 ? m3u8[0] : "", encrypt: "0" };
}

// ==================== 五个标准 handler ====================

/** 首页：导航分类 + 最新推荐 */
async function home(params, context) {
    try {
        OmniBox.log("info", `[${LOG_TAG}][home] 入口 params=${JSON.stringify(params || {})} from=${resolveFrom(context)}`);
        const html = await fetchHtml(`${BASE_URL}/`);
        const classes = parseClasses(html);
        const list = parseVodList(html);
        OmniBox.log("info", `[${LOG_TAG}][home] 返回 class=${classes.length} list=${list.length}`);
        return { class: classes, list };
    } catch (error) {
        OmniBox.log("error", `[${LOG_TAG}][home] 失败: ${error.message}`);
        return { class: [], list: [] };
    }
}

/**
 * 分类分页列表
 * - 页面没有稳定的“下一页”标记，这里按「本页是否有数据」推断 pagecount（有数据就再给一页额度）
 */
async function category(params, context) {
    try {
        const categoryId =
            String(params.categoryId || params.type_id || params.typeId || params.tid || params.id || "").trim() || "1";
        const page = toInt(params.page || params.pg) || 1;
        const url = categoryUrl(categoryId, page);
        OmniBox.log("info", `[${LOG_TAG}][category] 入口 categoryId=${categoryId} page=${page} url=${url} from=${resolveFrom(context)}`);

        const html = await fetchHtml(url);
        const list = parseVodList(html);
        OmniBox.log("info", `[${LOG_TAG}][category] 返回 list=${list.length} page=${page}`);
        return { page, pagecount: list.length > 0 ? page + 1 : 0, total: 0, list };
    } catch (error) {
        OmniBox.log("error", `[${LOG_TAG}][category] 失败: ${error.message}`);
        return { page: 1, pagecount: 0, total: 0, list: [] };
    }
}

/** 搜索：/search/-------------/?wd=关键词 */
async function search(params, context) {
    const keyword = String(params.keyword || params.wd || params.word || params.key || params.input || "").trim();
    const page = toInt(params.page || params.pg) || 1;
    if (!keyword) {
        OmniBox.log("warn", `[${LOG_TAG}][search] 缺少 keyword`);
        return { page: 1, pagecount: 0, total: 0, list: [] };
    }
    try {
        OmniBox.log("info", `[${LOG_TAG}][search] 入口 keyword=${keyword} page=${page} from=${resolveFrom(context)}`);
        const url = `${BASE_URL}/search/${"-".repeat(13)}/?wd=${encodeURIComponent(keyword)}${page > 1 ? `&page=${page}` : ""}`;
        const html = await fetchHtml(url);
        const list = parseVodList(html);
        OmniBox.log("info", `[${LOG_TAG}][search] 返回 list=${list.length}`);
        return { page, pagecount: list.length > 0 ? page + 1 : 0, total: 0, list };
    } catch (error) {
        OmniBox.log("error", `[${LOG_TAG}][search] 失败: ${error.message}`);
        return { page: 1, pagecount: 0, total: 0, list: [] };
    }
}

/** 详情：/content/{id}.html -> 线路 + 剧集 */
async function detail(params, context) {
    const raw = params.videoId || params.video_id || params.vod_id || params.vodId || params.id || params.ids || "";
    const ids = (Array.isArray(raw) ? raw : String(raw).split(","))
        .map((item) => String(item === undefined || item === null ? "" : item).trim())
        .filter(Boolean);
    if (ids.length === 0) {
        OmniBox.log("warn", `[${LOG_TAG}][detail] 缺少 videoId params=${JSON.stringify(params || {})}`);
        return { list: [] };
    }
    try {
        OmniBox.log("info", `[${LOG_TAG}][detail] 入口 ids=${ids.join(",")} from=${resolveFrom(context)}`);
        const list = [];
        for (const id of ids) {
            const html = await fetchHtml(`${BASE_URL}/content/${id}.html`);
            const $ = cheerio.load(html);
            const name = cleanTitle(
                $('meta[property="og:title"]').attr("content") || $("h1").first().text() || $("title").text()
            );
            const pic =
                $('meta[property="og:image"]').attr("content") ||
                $(".video-pic").first().attr("data-original") ||
                $(".detail-pic img").first().attr("data-original") ||
                "";
            const content = String($('meta[name="description"]').attr("content") || "").trim();
            const sources = parsePlaySources(html);
            list.push({
                vod_id: id,
                vod_name: name,
                vod_pic: absUrl(pic),
                vod_content: content,
                vod_play_from: sources.map((s) => s.name).join("$$$"),
                vod_play_url: sources.map((s) => s.episodes.map((ep) => `${ep.name}$${ep.playId}`).join("#")).join("$$$"),
                vod_play_sources: sources.length > 0 ? sources : undefined,
            });
            OmniBox.log(
                "info",
                `[${LOG_TAG}][detail] id=${id} name=${name} lines=${sources.map((s) => s.name).join("/") || "-"} eps=${sources
                    .map((s) => s.episodes.length)
                    .join("/")}`
            );
        }
        return { list };
    } catch (error) {
        OmniBox.log("error", `[${LOG_TAG}][detail] 失败: ${error.message}`);
        return { list: [] };
    }
}

/** 播放：打开 /play/xxx.html，从 player_aaaa 取真实地址 */
async function play(params, context) {
    const flag = String(params.flag || "");
    try {
        const rawPlayId = String(params.playId || params.play_id || params.url || params.id || "").trim();
        if (!rawPlayId) {
            throw new Error("playId 不能为空");
        }
        const target = absUrl(rawPlayId.split("|||")[0].trim());
        OmniBox.log("info", `[${LOG_TAG}][play] 入口 playId=${target} flag=${flag} from=${resolveFrom(context)}`);

        const html = await fetchHtml(target);
        const { url } = extractPlayerUrl(html);
        if (!url) {
            throw new Error("播放页未找到 player_aaaa.url / m3u8 地址");
        }
        const parse = /\.(m3u8|mp4|flv|mkv|ts)(\?|#|$)/i.test(url) ? 0 : 1;
        OmniBox.log("info", `[${LOG_TAG}][play] 返回 url=${url} parse=${parse}`);
        return {
            urls: [{ name: String(params.episodeName || "正片"), url }],
            flag: flag || "港剧网",
            header: { Referer: `${BASE_URL}/` },
            parse,
        };
    } catch (error) {
        OmniBox.log("error", `[${LOG_TAG}][play] 失败: ${error.message}`);
        return { urls: [], flag, header: {}, parse: 1 };
    }
}

module.exports = { home, category, detail, search, play };
runner.run(module.exports);
