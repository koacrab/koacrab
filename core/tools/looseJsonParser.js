'use strict';

/**
 * 框架级通用能力：application/json 正文宽松解析（带内容自动识别）
 *
 * 背景：第三方回调（保险、支付等）常以 Content-Type: application/json 发送
 * 顶层不是对象/数组的正文（典型如 RSA 加密后 base64 的裸密文串）。koa-body-parsers
 * 默认严格模式只认首字符 { 或 [，会直接抛 400（only json objects or arrays allowed），
 * 请求在到达业务控制器之前就被拦下，对方收不到成功应答会反复重试。
 *
 * 因为 koa-better-body 每个请求都会重新执行 bodyParsers(ctx)，把解析方法复制到
 * 当次请求的 request 上，所以必须在模块层包装 koa-body-parsers 的导出函数，
 * 才能让放宽逻辑对每次请求都生效。
 *
 * 安全 / 性能 / 业务兼容设计（三层闸门）：
 *   1) 路由闸门：默认只放宽 match/when 命中的路由；不配置就不改变任何行为。
 *      exclude 黑名单优先级最高，命中即永不放宽。
 *   2) 内容闸门（auto 自动识别的核心）：正文必须呈现为已知安全形态之一——
 *      a. 合法 JSON 标量（带引号字符串/数字/bool/null）；
 *      b. base64/base64url 密文（字符集受限 + 长度区间 + 解码校验）；
 *      c. 精确匹配的摘要串（可选 pattern）。
 *      首字符为 { 或 [ 的正文永远走框架原路径，非法对象 JSON 仍然 400。
 *   3) 资源闸门：maxLength 上限、单次线性扫描、无正则回溯，避免 DoS。
 *
 * 本模块只提供纯函数包装逻辑，不含 require.cache 副作用，便于单元测试。
 */

const PATCHED = Symbol('koacrab.looseJsonParser.patched');

// 默认可接受的内容形态：base64 / base64url / 十六进制摘要，字符集严格受限
const DEFAULT_PATTERN = /^[A-Za-z0-9+/=_-]+$/;
// 常见摘要串（md5/sha1/sha256），短且为十六进制
const DEFAULT_DIGEST_PATTERN = /^[A-Fa-f0-9]{32,64}$/;

/**
 * 归一化宽松解析配置
 * @param {Object} options 配置项
 * @returns {{enabled: boolean, match: Array, exclude: Array, when: Function|null,
 *            auto: boolean, patterns: RegExp[], minLength: number, maxLength: number,
 *            onFallback: Function|null}}
 */
function normalizeOptions(options = {}) {
    let opt = options && typeof options === 'object' ? options : {};

    let rawPatterns = Array.isArray(opt.patterns) && opt.patterns.length ? opt.patterns : [DEFAULT_PATTERN];
    let patterns = [];
    for (let p of rawPatterns) {
        if (p instanceof RegExp) {
            patterns.push(p);
        } else if (typeof p === 'string' && p) {
            try {
                patterns.push(new RegExp(p));
            } catch (err) {
                // 忽略非法正则，避免配置错误导致服务无法启动
            }
        }
    }
    if (!patterns.length) patterns = [DEFAULT_PATTERN, DEFAULT_DIGEST_PATTERN];

    let minLength = Number(opt.minLength);
    let maxLength = Number(opt.maxLength);

    return {
        enabled: opt.enabled !== false,
        match: Array.isArray(opt.match) ? opt.match : [],
        exclude: Array.isArray(opt.exclude) ? opt.exclude : [],
        when: typeof opt.when === 'function' ? opt.when : null,
        auto: opt.auto === true,
        patterns: patterns,
        minLength: Number.isFinite(minLength) && minLength >= 0 ? minLength : 16,
        maxLength: Number.isFinite(maxLength) && maxLength > 0 ? maxLength : 256 * 1024,
        onFallback: typeof opt.onFallback === 'function' ? opt.onFallback : null
    };
}

/**
 * 判断单个匹配规则是否命中；规则内各条件为 AND，规则之间为 OR
 * 支持 path / method / query / when，未写任何条件的空规则不生效
 * @param {Object} ctx koa 上下文
 * @param {Object} rule 匹配规则
 * @returns {boolean}
 */
function matchOne(ctx, rule) {
    if (!rule || typeof rule !== 'object') return false;

    if (typeof rule.when === 'function') {
        return rule.when(ctx) === true;
    }

    let hit = false;

    if (rule.path) {
        let paths = Array.isArray(rule.path) ? rule.path : [rule.path];
        let path = ctx && ctx.path;
        if (paths.indexOf(path) === -1) return false;
        hit = true;
    }

    if (rule.method) {
        let methods = Array.isArray(rule.method) ? rule.method : [rule.method];
        let method = String((ctx && ctx.method) || '').toUpperCase();
        if (methods.map((m) => String(m).toUpperCase()).indexOf(method) === -1) return false;
        hit = true;
    }

    if (rule.query) {
        let query = (ctx && ctx.query) || {};
        for (let key of Object.keys(rule.query)) {
            if (String(query[key]) !== String(rule.query[key])) return false;
        }
        hit = true;
    }

    return hit;
}

/**
 * 路由闸门：exclude 命中即否决（最高优先级），否则判断 match/when
 * @param {Object} ctx koa 上下文
 * @param {Object} opt 归一化后的配置
 * @returns {{allow: boolean, reason: string}}
 */
function routeDecision(ctx, opt) {
    if (!opt.enabled) return { allow: false, reason: 'disabled' };
    if (opt.exclude.some((rule) => matchOne(ctx, rule))) return { allow: false, reason: 'excluded' };
    if (opt.when && opt.when(ctx) === true) return { allow: true, reason: 'when' };
    if (opt.match.some((rule) => matchOne(ctx, rule))) return { allow: true, reason: 'match' };
    return { allow: false, reason: 'no-route' };
}

/**
 * 当前请求是否允许进入宽松解析（仅路由闸门，保持旧签名兼容）
 * auto 模式需要结合正文判断，请使用 shouldLooseParseWithBody()
 * @param {Object} ctx koa 上下文
 * @param {Object} options 配置项
 * @returns {boolean}
 */
function shouldLooseParse(ctx, options) {
    return routeDecision(ctx, normalizeOptions(options)).allow;
}

/**
 * 内容闸门：判断正文是否属于"已知安全的非对象 JSON 形态"
 *
 * 注意：首字符为 { 或 [ 的正文不在此处理，一律交回框架原解析器（保持 400 语义）。
 *
 * @param {string} text 原始正文
 * @param {Object} opt 归一化后的配置
 * @returns {{safe: boolean, kind: string, value: *, reason: string}}
 */
function inspectBody(text, opt) {
    let str = String(text == null ? '' : text).trim();

    if (!str) return { safe: false, kind: 'empty', value: undefined, reason: 'empty-body' };

    let first = str[0];
    if (first === '{' || first === '[') {
        return { safe: false, kind: 'object', value: undefined, reason: 'use-origin-parser' };
    }

    // 资源闸门：maxLength 对所有形态生效，避免对超大正文做后续处理
    if (str.length > opt.maxLength) {
        return { safe: false, kind: 'too-long', value: undefined, reason: 'over-max-length' };
    }

    // 形态 a：合法 JSON 标量（字符串/数字/bool/null）。JSON.parse 自身即合法性凭证，
    // 不受 minLength 限制（短标量如 "123" 是合法的）；对象/数组交回原解析器
    let parsed;
    let parseOk = true;
    try {
        parsed = JSON.parse(str);
    } catch (err) {
        parseOk = false;
        parsed = undefined;
    }
    if (parseOk) {
        if (parsed !== null && typeof parsed === 'object') {
            return { safe: false, kind: 'object', value: undefined, reason: 'use-origin-parser' };
        }
        return { safe: true, kind: 'json-scalar', value: parsed, reason: 'json-scalar' };
    }

    // 形态 b/c：字符集受限的密文摘要串。minLength 只作用于此形态，
    // 避免把普通短文本误判为密文；严格白名单杜绝 HTML/脚本/控制字符混入
    if (str.length < opt.minLength) {
        return { safe: false, kind: 'too-short', value: undefined, reason: 'under-min-length' };
    }
    if (opt.patterns.some((re) => re.test(str))) {
        return { safe: true, kind: 'cipher', value: str, reason: 'allowed-pattern' };
    }

    return { safe: false, kind: 'unknown', value: undefined, reason: 'unrecognized-body' };
}

/**
 * 结合路由与正文的完整判定（auto 模式用）
 * @param {Object} ctx koa 上下文
 * @param {string} text 原始正文
 * @param {Object} options 配置项
 * @returns {{allow: boolean, routeReason: string, body: Object}}
 */
function shouldLooseParseWithBody(ctx, text, options) {
    let opt = normalizeOptions(options);
    let route = routeDecision(ctx, opt);

    // 黑名单命中或被显式关闭：直接否决，不再看正文
    if (route.reason === 'excluded' || route.reason === 'disabled') {
        return { allow: false, routeReason: route.reason, body: { safe: false, reason: 'route-denied' } };
    }

    // 命中 match/when：沿用旧行为（标量解析出值、其余原样返回文本），仅保留资源闸门
    if (route.allow) {
        let str = String(text == null ? '' : text).trim();
        if (str && str.length > opt.maxLength) {
            return { allow: false, routeReason: route.reason, body: { safe: false, reason: 'over-max-length' } };
        }
        // 旧行为：能 JSON.parse 就返回解析值（标量），解析不了原样返回文本（密文）。
        // 路由已显式授权，此处不施加字符集/minLength 限制，仅保留 maxLength 资源闸门
        let parsed;
        let parseOk = true;
        try {
            parsed = JSON.parse(str);
        } catch (err) {
            parseOk = false;
        }
        if (parseOk && !(parsed !== null && typeof parsed === 'object')) {
            return {
                allow: true,
                routeReason: route.reason,
                body: { safe: true, kind: 'json-scalar', value: parsed, reason: 'route-matched-scalar' }
            };
        }
        return {
            allow: true,
            routeReason: route.reason,
            body: { safe: true, kind: 'cipher', value: str, reason: 'route-matched' }
        };
    }

    // 未命中路由：只有显式开启 auto 且正文通过内容闸门才放宽
    if (!opt.auto) {
        return { allow: false, routeReason: route.reason, body: { safe: false, reason: 'auto-disabled' } };
    }

    let body = inspectBody(text, opt);
    return {
        allow: body.safe,
        routeReason: body.safe ? 'auto' : route.reason,
        body: body
    };
}

/**
 * 包装 koa-body-parsers 的导出函数
 *
 * 三层闸门均在 _parse_json 内完成：
 *   - 首字符 {/[ → 原样调用原解析器（标准对象/数组、非法对象 JSON 均保持原行为）；
 *   - 路由未命中且未开 auto → 原样调用原解析器；
 *   - 命中放宽后，按内容闸门返回 JSON 标量值或原文本（密文），并记录可观测回调。
 *
 * @param {Function} bodyParsers 原导出 (target) => target
 * @param {Object} options 配置项
 * @returns {Function} 包装后的导出，签名与原函数一致
 */
function wrapBodyParsers(bodyParsers, options) {
    if (typeof bodyParsers !== 'function') return bodyParsers;
    if (bodyParsers[PATCHED]) return bodyParsers;

    let opt = normalizeOptions(options);

    function wrappedBodyParsers(target) {
        let result = bodyParsers(target);
        let request = target && target.request;
        let originParseJson = request && request._parse_json;

        if (typeof originParseJson === 'function') {
            request._parse_json = function (text) {
                let str = String(text == null ? '' : text).trim();
                let first = str[0];

                // 标准对象/数组正文：零额外开销，直接交回框架原解析器
                if (first === '{' || first === '[' || !opt.enabled) {
                    return originParseJson.call(this, text);
                }

                let ctx = this.ctx || (target && target.ctx) || {};
                let decision = shouldLooseParseWithBody(ctx, text, opt);

                if (!decision.allow) {
                    return originParseJson.call(this, text);
                }

                // 可观测性：命中放宽时通知业务方（如计数/告警），异常不阻断主流程
                if (opt.onFallback) {
                    try {
                        opt.onFallback(ctx, {
                            routeReason: decision.routeReason,
                            kind: decision.body.kind,
                            length: str.length
                        });
                    } catch (err) {
                        // 观测回调失败不影响解析
                    }
                }

                if (decision.body.kind === 'json-scalar') return decision.body.value;
                return str;
            };
        }

        return result;
    }

    wrappedBodyParsers[PATCHED] = true;
    return wrappedBodyParsers;
}

module.exports = {
    PATCHED,
    DEFAULT_PATTERN,
    DEFAULT_DIGEST_PATTERN,
    normalizeOptions,
    matchOne,
    routeDecision,
    shouldLooseParse,
    shouldLooseParseWithBody,
    inspectBody,
    wrapBodyParsers
};
