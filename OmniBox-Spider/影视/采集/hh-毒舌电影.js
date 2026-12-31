// @name hh-毒舌电影
// @description 影视站：https://www.dushe05.com/ ，支持首页、分类、详情与播放（搜索为前端渲染，暂不支持）
// @dependencies cheerio
// @version 1.0.0
// @downloadURL https://raw.githubusercontent.com/badboy-wq/tv-spider/master/OmniBox-Spider/%E5%BD%B1%E8%A7%86/%E9%87%87%E9%9B%86/hh-%E6%AF%92%E8%88%8C%E7%94%B5%E5%BD%B1.js

/**
 * 毒舌电影（dushe05）OmniBox 采集源
 *
 * - 站点：https://www.dushe05.com/（与 hh-毒舌03 / hh-毒舌影视 同族模板，但域与路径不同，不能互相套用）
 * - 首页 / 列表：条目链接形如 /detail/{id}.html；分类页 /channel/{分类id}.html，翻页 /channel/{分类id}-{页码}.html
 * - 详情：/detail/{id}.html
 *     线路名：.source-item 内的 .source-item-label
 *     剧集：.episode-list 块内的 a.episode-item，href 形如 /play/{vodId}-{lineId}-{epId}.html
 * - 播放：/play/{vodId}-{lineId}-{epId}.html 页面内联 `const playSource = { src: "https://.../index.m3u8" }`，
 *         直接取 src 作为 m3u8 直链（parse=0）；兜底再匹配页面里的 m3u8
 * - 搜索：/search 页面由前端渲染（HTML 里没有 /detail/ 结果），因此 search() 记录告警并返回空列表
 * - 图片：列表/详情用 data-original 懒加载，多为 /vod1/... 相对路径，返回前补全为站点绝对地址
 */

const OmniBox = require("omnibox_sdk");
const runner = require("spider_runner");
const cheerio = require("cheerio");

// ==================== 配置区域 ====================
const BASE_URL = (process.env.DUSHE05_HOST || "https://www.dushe05.com").replace(/\/$/, "");
const UA =
    process.env.DUSHE05_UA ||
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";
const LOG_TAG = "dushe05";
// 线路名缺失时的兜底前缀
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

function cleanName(text) {
    return String(text || "")
        .replace(/\s+/g, " ")
        .replace(/-高清免费在线观看.*$/, "")
        .replace(/-在线观看.*$/, "")
        .replace(/线上看$/, "")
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

/** 列表页条目解析（首页 / 分类共用）：a[href=/detail/{id}.html] 去重合并 */
function parseVodList(html) {
    const $ = cheerio.load(html);
    const result = [];
    const seen = new Set();
    $('a[href*="/detail/"]').each((_, el) => {
        const $a = $(el);
        const href = String($a.attr("href") || "");
        const hit = href.match(/\/detail\/(\d+)\.html/);
        if (!hit) {
            return;
        }
        const id = hit[1];
        if (seen.has(id)) {
            return;
        }
        seen.add(id);

        const box = $a.closest(".module-item").length ? $a.closest(".module-item") : $a.closest("li");

        // 卡片里有多个 .v-item-title（含 display:none 的站点广告），只取可见且非广告的那个
        let title = "";
        box.find(".v-item-title, .v-item-name, h5").each((___, node) => {
            if (title) {
                return;
            }
            const $node = $(node);
            const style = String($node.attr("style") || "").toLowerCase();
            const text = cleanName($node.text());
            if (!text || style.includes("display:none") || style.includes("display: none")) {
                return;
            }
            if (/kekys|可可影视/i.test(text)) {
                return;
            }
            title = text;
        });
        if (!title) {
            title = cleanName($a.attr("title")) || cleanName(box.find("h5").first().text());
        }

        // 封面：跳过占位图（logo_placeholder），优先取 /vod1/ 或 /upload/ 的真实封面
        let pic = "";
        box.find("img").each((___, node) => {
            if (pic) {
                return;
            }
            const $img = $(node);
            const candidate = String($img.attr("data-original") || $img.attr("data-src") || $img.attr("src") || "");
            if (!candidate || /logo_placeholder/i.test(candidate)) {
                return;
            }
            pic = candidate;
        });

        const remark = String(box.find(".v-item-bottom").first().text() || box.find(".note").first().text() || "")
            .replace(/\s+/g, " ")
            .trim();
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

/** 首页导航分类：a[href=/channel/{id}.html] */
function parseClasses(html) {
    const $ = cheerio.load(html);
    const seen = new Set();
    const classes = [];
    $('a[href^="/channel/"]').each((_, el) => {
        const $a = $(el);
        const hit = String($a.attr("href") || "").match(/\/channel\/(\d+)\.html/);
        if (!hit) {
            return;
        }
        const id = hit[1];
        const name = String($a.text() || "").replace(/\s+/g, "").trim();
        if (!name || seen.has(id) || name.length > 8) {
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
    return page <= 1 ? `${BASE_URL}/channel/${id}.html` : `${BASE_URL}/channel/${id}-${page}.html`;
}

/**
 * 详情页线路与剧集解析
 * - 线路名：.source-item 里的 .source-item-label（顺序与 .episode-list 块一致）
 * - 剧集：.episode-list 内 a.episode-item，href=/play/{vodId}-{lineId}-{epId}.html
 */
function parsePlaySources(html) {
    const $ = cheerio.load(html);
    const labels = [];
    $(".source-item").each((_, el) => {
        labels.push(String($(el).find(".source-item-label").first().text() || "").replace(/\s+/g, " ").trim());
    });

    const sources = [];
    $(".episode-list").each((idx, listEl) => {
        const episodes = [];
        $(listEl)
            .find("a.episode-item, a[href*='/play/']")
            .each((i, a) => {
                const $a = $(a);
                const href = String($a.attr("href") || "");
                if (!/\/play\/\d+-\d+-\d+\.html/.test(href)) {
                    return;
                }
                const name = String($a.text() || "").replace(/\s+/g, " ").trim() || `第${i + 1}集`;
                episodes.push({ name, playId: absUrl(href) });
            });
        if (episodes.length === 0) {
            return;
        }
        const label = labels[idx] || `${FALLBACK_LINE_PREFIX}${idx + 1}`;
        sources.push({ name: label || `${FALLBACK_LINE_PREFIX}${idx + 1}`, episodes });
    });
    return sources;
}

/** 播放页：取内联 playSource.src（m3u8 直链），兜底再匹配页面 m3u8 */
function extractPlayUrl(html) {
    const hit = html.match(/playSource\s*=\s*\{[^}]*?src\s*:\s*["']([^"']+)["']/);
    if (hit && /^https?:\/\//i.test(hit[1])) {
        return hit[1].replace(/\\\//g, "/");
    }
    const m3u8 = html.match(/https?:\/\/[^"'\s\\]+\.m3u8[^"'\s\\]*/i);
    return m3u8 ? m3u8[0] : "";
}

/**
 * 详情阶段轻量探测前几条线路：部分线路（如 4K 线）播放页里 playSource.src 是空串，
 * 这时把可直链播放的线路提到最前，避免默认播放直接空结果。最多探测 3 条线路各 1 集。
 */
async function pickPlayableFirst(sources) {
    const limit = Math.min(sources.length, 3);
    for (let i = 0; i < limit; i++) {
        const first = sources[i] && sources[i].episodes && sources[i].episodes[0];
        if (!first) {
            continue;
        }
        try {
            const html = await fetchHtml(first.playId);
            if (extractPlayUrl(html)) {
                if (i > 0) {
                    const [picked] = sources.splice(i, 1);
                    sources.unshift(picked);
                    OmniBox.log("info", `[${LOG_TAG}][detail] 前 ${i} 条线路播放页无直链，已把「${picked.name}」提到最前`);
                }
                return;
            }
            OmniBox.log("warn", `[${LOG_TAG}][detail] 线路「${sources[i].name}」首集播放页没有直链`);
        } catch (error) {
            OmniBox.log("warn", `[${LOG_TAG}][detail] 探测线路「${sources[i].name}」失败: ${error.message}`);
        }
    }
}

// ==================== 五个标准 handler ====================

/** 首页：导航分类 + 推荐列表 */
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

/** 分类分页列表（pagecount 按本页是否有数据推断） */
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

/** 搜索：站点搜索页为前端渲染，HTML 里拿不到 /detail/ 结果，直接返回空并告警 */
async function search(params, context) {
    const keyword = String(params.keyword || params.wd || params.word || params.key || params.input || "").trim();
    OmniBox.log(
        "warn",
        `[${LOG_TAG}][search] 站点搜索页为前端渲染，暂不支持搜索：keyword=${keyword} from=${resolveFrom(context)} → 返回空结果`
    );
    return { page: 1, pagecount: 0, total: 0, list: [] };
}

/** 详情：/detail/{id}.html -> 线路 + 剧集 */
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
            const html = await fetchHtml(`${BASE_URL}/detail/${id}.html`);
            const $ = cheerio.load(html);
            const name = cleanName($("h1").first().text() || $("title").text());
            const pic =
                $('meta[property="og:image"]').attr("content") ||
                $("img")
                    .filter((_, el) => /\/vod1\/|\/upload\//.test(String($(el).attr("data-original") || $(el).attr("src") || "")))
                    .first()
                    .attr("data-original") ||
                "";
            const content = String($('meta[name="description"]').attr("content") || "").trim();
            const sources = parsePlaySources(html);
            await pickPlayableFirst(sources);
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
                `[${LOG_TAG}][detail] id=${id} name=${name} lines=${sources.length} eps=${sources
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

/** 播放：打开 /play/{vodId}-{lineId}-{epId}.html，取内联 playSource.src */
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
        const url = extractPlayUrl(html);
        if (!url) {
            throw new Error("播放页未找到 playSource.src / m3u8 地址");
        }
        const parse = /\.(m3u8|mp4|flv|mkv|ts)(\?|#|$)/i.test(url) ? 0 : 1;
        OmniBox.log("info", `[${LOG_TAG}][play] 返回 url=${url} parse=${parse}`);
        return {
            urls: [{ name: String(params.episodeName || "正片"), url }],
            flag: flag || "毒舌电影",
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
