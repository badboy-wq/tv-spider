// @name hh-电影天堂资源
// @description MacCMS 接口源：http://dyttzyw.tv（电影天堂资源），支持首页、分类、筛选、搜索、详情与直链播放
// @version 1.0.0
// @downloadURL https://raw.githubusercontent.com/badboy-wq/tv-spider/master/OmniBox-Spider/%E5%BD%B1%E8%A7%86/%E9%87%87%E9%9B%86/hh-%E7%94%B5%E5%BD%B1%E5%A4%A9%E5%A0%82%E8%B5%84%E6%BA%90.js

/**
 * 电影天堂资源（MacCMS v10 采集接口）OmniBox 采集源
 *
 * - 站点：http://dyttzyw.tv/
 * - 接口：http://dyttzyw.tv/api.php/provide/vod（ac=list 取分类 / ac=videolist 取带封面列表 / ac=detail 取详情）
 * - 播放：接口 vod_play_url 一般是 m3u8 直链（parse=0）；非直链（分享页 / 网页地址）按 parse=1 交给客户端处理
 * - 搜索：接口支持 wd 搜索（ac=videolist&wd=keyword），search() 直接走接口
 * - 筛选：分类支持接口原生 h 参数（最近 N 小时更新），由 home().filters 下发、category() 解析
 * - 分类：接口按 1 / 3 / 4 查询恒返回 0 条，首页已隐藏这些顶级分类
 */

const OmniBox = require("omnibox_sdk");
const runner = require("spider_runner");

// ==================== 配置区域 ====================
// 采集接口地址（优先使用环境变量）
const SITE_API = process.env.DYTTZYW_SITE_API || "http://dyttzyw.tv/api.php/provide/vod";
// 备用接口地址（主接口失败时自动重试；留空则只请求主接口）
const SITE_API_FALLBACK = process.env.DYTTZYW_SITE_API_FALLBACK || "";
// 站点主地址，用于 Referer 与补全相对链接
const SITE_HOST = process.env.DYTTZYW_HOST || "http://dyttzyw.tv";
// 分类屏蔽关键词：JSON 数组 ["伦理"] / 逗号 / 竖线分隔
// - 未设置 EXCLUDE_CLASS_NAMES：使用 DEFAULT_EXCLUDE_CLASS_NAMES（默认屏蔽成人向分类）
// - 显式留空 EXCLUDE_CLASS_NAMES=""：不屏蔽任何分类
const DEFAULT_EXCLUDE_CLASS_NAMES = ["伦理", "三级", "两性", "写真", "擦边", "情色"];
const EXCLUDE_CLASS_NAMES_ENV =
    process.env.EXCLUDE_CLASS_NAMES === undefined ? DEFAULT_EXCLUDE_CLASS_NAMES.join(",") : process.env.EXCLUDE_CLASS_NAMES;
// 接口按这些顶级分类查询返回 0 条，首页直接隐藏
const EMPTY_CLASS_IDS = ["1","3","4"];
// 线路别名（接口 vod_play_from -> 展示名）
const LINE_NAME_ALIASES = {"dytt":"电影天堂分享","dyttm3u8":"电影天堂M3U8"};
// 接口是否支持 wd 搜索（false 时 search() 直接返回空并打告警日志）
const SEARCH_SUPPORTED = true;
// 接口请求头
const REQUEST_HEADERS = {
    "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36",
    Accept: "application/json, text/plain, */*",
    Referer: `${SITE_HOST}/`,
};
// ==================== 配置区域结束 ====================

const LOG_TAG = "dyttzyw";

/** 解析分类屏蔽关键词 */
function parseExcludeClassNames() {
    const text = String(EXCLUDE_CLASS_NAMES_ENV || "").trim();
    if (!text) {
        return [];
    }
    let values = [];
    if (text.startsWith("[") && text.endsWith("]")) {
        try {
            const parsed = JSON.parse(text);
            if (Array.isArray(parsed)) {
                values = parsed;
            }
        } catch (error) {
            OmniBox.log("warn", `[${LOG_TAG}] EXCLUDE_CLASS_NAMES 解析失败: ${error.message}`);
        }
    }
    if (values.length === 0) {
        values = text.split(/[,，|]/g);
    }
    return Array.from(new Set(values.map((item) => String(item || "").trim()).filter(Boolean)));
}

const EXCLUDE_CLASS_NAMES = parseExcludeClassNames();

function shouldExcludeClassName(name) {
    const className = String(name || "").trim();
    if (!className || EXCLUDE_CLASS_NAMES.length === 0) {
        return false;
    }
    return EXCLUDE_CLASS_NAMES.some((keyword) => className.includes(keyword));
}

/** 请求单个接口地址，返回解析后的 JSON */
async function requestApiOnce(base, params = {}) {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined && value !== null && value !== "") {
            qs.append(key, String(value));
        }
    });
    const url = `${String(base).replace(/\/+$/, "")}?${qs.toString()}`;
    OmniBox.log("info", `[${LOG_TAG}] 请求接口: ${url}`);

    const res = await OmniBox.request(url, { method: "GET", headers: REQUEST_HEADERS });
    const body = String((res && (res.body || res.data)) || "");
    if (!res || res.statusCode !== 200) {
        throw new Error(`HTTP ${res && res.statusCode}: ${body.slice(0, 120)}`);
    }
    const text = body.trim();
    if (!text.startsWith("{")) {
        // 站点在关闭搜索等场景会返回纯文本，例如「暂不支持搜索」
        throw new Error(`接口返回非 JSON: ${text.slice(0, 60)}`);
    }
    try {
        return JSON.parse(text);
    } catch (error) {
        throw new Error(`接口 JSON 解析失败: ${error.message}`);
    }
}

/** 请求接口，主地址失败时自动切换备用地址 */
async function requestSiteAPI(params = {}) {
    const bases = [SITE_API, SITE_API_FALLBACK].filter(Boolean);
    let lastError = null;
    for (let i = 0; i < bases.length; i++) {
        try {
            const data = await requestApiOnce(bases[i], params);
            if (i > 0) {
                OmniBox.log("info", `[${LOG_TAG}] 主接口不可用，已切换备用接口: ${bases[i]}`);
            }
            return data;
        } catch (error) {
            lastError = error;
            OmniBox.log("warn", `[${LOG_TAG}] 接口失败(${bases[i]}): ${error.message}`);
        }
    }
    throw lastError || new Error("接口请求失败");
}

/** 补全相对图片地址 */
function absPic(raw) {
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
        return new URL(value, `${SITE_HOST}/`).toString();
    } catch (_) {
        return value;
    }
}

/** 列表项 -> OmniBox VodItem */
function formatVideos(list) {
    if (!Array.isArray(list)) {
        return [];
    }
    return list
        .map((item) => {
            if (!item || typeof item !== "object") {
                return null;
            }
            return {
                vod_id: String(item.vod_id || ""),
                vod_name: String(item.vod_name || ""),
                vod_pic: absPic(item.vod_pic || item.vod_pic_thumb || ""),
                type_id: String(item.type_id || ""),
                type_name: String(item.type_name || ""),
                vod_remarks: String(item.vod_remarks || ""),
                vod_year: String(item.vod_year || ""),
            };
        })
        .filter(Boolean);
}

/** 去除 HTML 标签，清理简介 */
function stripHtml(text) {
    return String(text || "")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
}

/** 安全转整数 */
function toInt(value) {
    if (typeof value === "number") {
        return Number.isFinite(value) ? Math.floor(value) : 0;
    }
    const num = parseInt(String(value === undefined || value === null ? "" : value), 10);
    return Number.isNaN(num) ? 0 : num;
}

/** 线路名别名 */
function resolveLineName(rawName, index) {
    const name = String(rawName || "").trim();
    if (!name) {
        return `线路${index + 1}`;
    }
    return LINE_NAME_ALIASES[name] || name;
}

/** 列表项按分类名二次过滤（命中 EXCLUDE_CLASS_NAMES 的直接丢弃） */
function filterExcludedVideos(videos) {
    if (EXCLUDE_CLASS_NAMES.length === 0) {
        return videos;
    }
    return videos.filter((item) => !shouldExcludeClassName(item && item.type_name));
}

/**
 * MacCMS vod_play_from / vod_play_url -> OmniBox vod_play_sources
 * - 多线路用 $$$ 分隔，单线路内 集名$地址 用 # 分隔
 * - playId 存真实播放地址，parse 在 play() 阶段判断
 */
function buildPlaySources(vodPlayFrom, vodPlayUrl) {
    const sources = [];
    const nameGroups = String(vodPlayFrom || "").split("$$$");
    const urlGroups = String(vodPlayUrl || "").split("$$$");
    const maxLength = Math.max(nameGroups.length, urlGroups.length);

    for (let i = 0; i < maxLength; i++) {
        const group = String(urlGroups[i] || "").trim();
        if (!group) {
            continue;
        }
        const episodes = [];
        group
            .split("#")
            .map((segment) => segment.trim())
            .filter(Boolean)
            .forEach((segment, epIndex) => {
                const parts = segment.split("$");
                let episodeName = "";
                let playId = "";
                if (parts.length >= 2) {
                    episodeName = parts[0].trim();
                    playId = parts.slice(1).join("$").trim();
                } else {
                    playId = parts[0].trim();
                }
                if (!playId) {
                    return;
                }
                episodes.push({
                    name: episodeName || `第${epIndex + 1}集`,
                    playId,
                });
            });

        if (episodes.length === 0) {
            continue;
        }
        sources.push({
            name: resolveLineName(nameGroups[i], i),
            episodes,
        });
    }
    return sources;
}

/** 详情项 -> OmniBox VodItem（含 vod_play_sources 与旧链路 vod_play_from / vod_play_url） */
function formatDetailVideos(list) {
    if (!Array.isArray(list)) {
        return [];
    }
    return list
        .map((item) => {
            if (!item || typeof item !== "object") {
                return null;
            }
            const vodId = String(item.vod_id || "");
            if (!vodId) {
                return null;
            }
            const playSources = buildPlaySources(item.vod_play_from, item.vod_play_url);
            return {
                vod_id: vodId,
                vod_name: String(item.vod_name || ""),
                vod_pic: absPic(item.vod_pic || item.vod_pic_thumb || ""),
                type_id: String(item.type_id || ""),
                type_name: String(item.type_name || ""),
                vod_year: String(item.vod_year || ""),
                vod_area: String(item.vod_area || ""),
                vod_remarks: String(item.vod_remarks || ""),
                vod_actor: String(item.vod_actor || ""),
                vod_director: String(item.vod_director || ""),
                vod_content: stripHtml(item.vod_content || item.vod_blurb),
                vod_douban_score: String(item.vod_douban_score || item.vod_score || ""),
                // 兼容宿主旧展示链路：线路名用 $$$ 分隔，集名$地址 用 # 分隔
                vod_play_from: playSources.map((source) => source.name).join("$$$"),
                vod_play_url: playSources
                    .map((source) => source.episodes.map((ep) => `${ep.name}$${ep.playId}`).join("#"))
                    .join("$$$"),
                vod_play_sources: playSources.length > 0 ? playSources : undefined,
            };
        })
        .filter(Boolean);
}

/** class 列表 -> OmniBox class（隐藏空分类 + 屏蔽关键词 + 去重） */
function formatClasses(classes) {
    if (!Array.isArray(classes)) {
        return [];
    }
    const seen = new Set();
    const result = [];
    for (const cls of classes) {
        if (!cls || typeof cls !== "object") {
            continue;
        }
        const typeId = String(cls.type_id || "").trim();
        const typeName = String(cls.type_name || "").trim();
        if (!typeId || !typeName || seen.has(typeId)) {
            continue;
        }
        if (EMPTY_CLASS_IDS.includes(typeId)) {
            continue;
        }
        if (shouldExcludeClassName(typeName)) {
            continue;
        }
        seen.add(typeId);
        result.push({ type_id: typeId, type_name: typeName });
    }
    return result;
}

/** 筛选器：时间范围（接口原生 h 参数，单位小时） */
const TIME_FILTER_VALUES = [
    { name: "全部", value: "all" },
    { name: "最近一天", value: "24" },
    { name: "最近三天", value: "72" },
    { name: "最近一周", value: "168" },
    { name: "最近一月", value: "720" },
];

function buildHomeFilters(classes) {
    const filters = {};
    for (const cls of classes) {
        filters[cls.type_id] = [
            {
                key: "h",
                name: "时间",
                init: "all",
                value: TIME_FILTER_VALUES.map((item) => ({ ...item })),
            },
        ];
    }
    return filters;
}

/** 解析 category 的筛选参数，兼容 filters / extend / ext / filter（对象、JSON、base64 JSON） */
function parseCategoryFilters(params = {}) {
    const result = {};
    const merge = (value) => {
        if (!value) {
            return;
        }
        if (typeof value === "object") {
            Object.assign(result, value);
            return;
        }
        const text = String(value).trim();
        if (!text) {
            return;
        }
        try {
            const parsed = JSON.parse(text);
            if (parsed && typeof parsed === "object") {
                Object.assign(result, parsed);
                return;
            }
        } catch (_) {
            /* 继续尝试 base64 */
        }
        try {
            const parsed = JSON.parse(Buffer.from(text, "base64").toString("utf8"));
            if (parsed && typeof parsed === "object") {
                Object.assign(result, parsed);
            }
        } catch (_) {
            OmniBox.log("warn", `[${LOG_TAG}][category] 忽略无法解析的筛选参数: ${text.slice(0, 60)}`);
        }
    };
    merge(params.filters);
    merge(params.extend);
    merge(params.ext);
    merge(params.filter);
    return result;
}

/** 取调用端标识（web 默认） */
function resolveFrom(context) {
    return (context && context.from) || "web";
}

// ==================== 五个标准 handler ====================

/**
 * 首页：分类列表 + 最新推荐
 * - ac=list 返回 class 数组，但列表项不带封面
 * - ac=videolist 返回带封面的列表（不带 class），两个接口各取所需
 */
async function home(params, context) {
    const from = resolveFrom(context);
    try {
        OmniBox.log("info", `[${LOG_TAG}][home] 入口 params=${JSON.stringify(params || {})} from=${from}`);

        const classResp = await requestSiteAPI({ ac: "list", pg: "1" });
        const classes = formatClasses(classResp.class);
        if (classes.length === 0) {
            OmniBox.log("warn", `[${LOG_TAG}][home] 分类为空，检查接口是否改版`);
        }

        let list = [];
        try {
            const videoResp = await requestSiteAPI({ ac: "videolist", pg: "1" });
            list = filterExcludedVideos(formatVideos(videoResp.list));
        } catch (error) {
            OmniBox.log("warn", `[${LOG_TAG}][home] videolist 失败，回退 ac=list 列表: ${error.message}`);
            list = filterExcludedVideos(formatVideos(classResp.list));
        }

        OmniBox.log("info", `[${LOG_TAG}][home] 返回 class=${classes.length} list=${list.length}`);
        return { class: classes, list, filters: buildHomeFilters(classes) };
    } catch (error) {
        OmniBox.log("error", `[${LOG_TAG}][home] 失败: ${error.message}`);
        return { class: [], list: [] };
    }
}

/**
 * 分类分页列表
 * - 兼容 categoryId / type_id / typeId / tid / id
 * - 支持时间筛选 filters.h（小时），非法值忽略
 */
async function category(params, context) {
    const from = resolveFrom(context);
    try {
        const categoryId =
            String(params.categoryId || params.type_id || params.typeId || params.tid || params.id || "").trim() || "1";
        const page = toInt(params.page || params.pg) || 1;
        const filters = parseCategoryFilters(params);
        const hours = String(filters.h === undefined || filters.h === null ? "" : filters.h).trim();
        OmniBox.log(
            "info",
            `[${LOG_TAG}][category] 入口 categoryId=${categoryId} page=${page} filters=${JSON.stringify(filters)} from=${from}`
        );

        const query = { ac: "videolist", t: categoryId, pg: String(page) };
        if (/^\d+$/.test(hours) && Number(hours) > 0) {
            query.h = hours;
        }

        const data = await requestSiteAPI(query);
        const list = filterExcludedVideos(formatVideos(data.list));
        const result = {
            page: toInt(data.page) || page,
            pagecount: toInt(data.pagecount),
            total: toInt(data.total),
            list,
        };
        OmniBox.log(
            "info",
            `[${LOG_TAG}][category] 返回 list=${list.length} page=${result.page}/${result.pagecount} total=${result.total}`
        );
        return result;
    } catch (error) {
        OmniBox.log("error", `[${LOG_TAG}][category] 失败: ${error.message}`);
        return { page: 1, pagecount: 0, total: 0, list: [] };
    }
}

/** 搜索（SEARCH_SUPPORTED=false 时直接返回空并打告警） */
async function search(params, context) {
    const keyword = String(params.keyword || params.wd || params.word || params.key || params.input || "").trim();
    const page = toInt(params.page || params.pg) || 1;
    if (!SEARCH_SUPPORTED) {
        OmniBox.log("warn", `[${LOG_TAG}][search] 站点接口不支持搜索，keyword=${keyword} → 返回空结果`);
        return { page: 1, pagecount: 0, total: 0, list: [] };
    }
    try {
        OmniBox.log("info", `[${LOG_TAG}][search] 入口 keyword=${keyword} page=${page} from=${resolveFrom(context)}`);
        const data = await requestSiteAPI({ ac: "videolist", wd: keyword, pg: String(page) });
        const list = filterExcludedVideos(formatVideos(data.list));
        const result = { page: toInt(data.page) || page, pagecount: toInt(data.pagecount), total: toInt(data.total), list };
        OmniBox.log("info", `[${LOG_TAG}][search] 返回 list=${list.length} total=${result.total}`);
        return result;
    } catch (error) {
        OmniBox.log("error", `[${LOG_TAG}][search] 失败: ${error.message}`);
        return { page: 1, pagecount: 0, total: 0, list: [] };
    }
}

/** 从 params 中收集视频 ID（兼容 videoId / video_id / vod_id / vodId / id / ids） */
function collectVideoIds(params = {}) {
    const raw = params.videoId || params.video_id || params.vod_id || params.vodId || params.id || params.ids || "";
    const parts = Array.isArray(raw) ? raw : String(raw).split(",");
    return parts
        .map((item) => String(item === undefined || item === null ? "" : item).trim())
        .filter(Boolean);
}

/** 详情：ac=detail&ids=... -> 含 vod_play_sources 的详情项 */
async function detail(params, context) {
    const from = resolveFrom(context);
    try {
        const ids = collectVideoIds(params);
        if (ids.length === 0) {
            OmniBox.log("warn", `[${LOG_TAG}][detail] 缺少 videoId params=${JSON.stringify(params || {})}`);
            return { list: [] };
        }
        OmniBox.log("info", `[${LOG_TAG}][detail] 入口 ids=${ids.join(",")} from=${from}`);

        const data = await requestSiteAPI({ ac: "detail", ids: ids.join(",") });
        const list = formatDetailVideos(data.list);
        const first = list[0];
        OmniBox.log(
            "info",
            `[${LOG_TAG}][detail] 返回 items=${list.length}` +
                (first
                    ? ` name=${first.vod_name} lines=${first.vod_play_from || "-"} eps=${(first.vod_play_sources || [])
                          .map((source) => source.episodes.length)
                          .join("/")}`
                    : " source=空")
        );
        return { list };
    } catch (error) {
        OmniBox.log("error", `[${LOG_TAG}][detail] 失败: ${error.message}`);
        return { list: [] };
    }
}

/**
 * 播放
 * - 接口返回 m3u8 / mp4 直链时 parse=0；分享页等非直链按 parse=1 交给客户端处理
 * - 兼容历史 playId 里带 "|||meta" 的写法（只取前面真实地址）
 */
async function play(params, context) {
    const flag = String(params.flag || "");
    try {
        const rawPlayId = String(params.playId || params.play_id || params.url || params.id || "").trim();
        if (!rawPlayId) {
            throw new Error("playId 不能为空");
        }
        const playId = rawPlayId.split("|||")[0].trim();
        const isHttp = /^https?:\/\//i.test(playId);
        const isDirect = isHttp && /\.(m3u8|mp4|flv|mkv|ts)(\?|#|$)/i.test(playId);
        const parse = isDirect ? 0 : 1;
        OmniBox.log(
            "info",
            `[${LOG_TAG}][play] 入口 playId=${playId.slice(0, 160)} flag=${flag} parse=${parse} from=${resolveFrom(context)}`
        );

        return {
            urls: [{ name: String(params.episodeName || "正片"), url: playId }],
            flag: flag || "电影天堂M3U8",
            header: {},
            parse,
        };
    } catch (error) {
        OmniBox.log("error", `[${LOG_TAG}][play] 失败: ${error.message}`);
        return { urls: [], flag, header: {}, parse: 1 };
    }
}

module.exports = { home, category, detail, search, play };
runner.run(module.exports);
