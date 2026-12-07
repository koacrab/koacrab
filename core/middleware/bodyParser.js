'use strict';

/**
 * bodyParser 中间件（框架级）
 *
 * 在 koa-better-body 加载之前，按项目配置把 koa-body-parsers 的导出包装为
 * 「允许指定路由的 application/json 正文为非对象/数组」，并在构造 koa-better-body
 * 中间件时透传 bodyParser.options。
 *
 * 配置示例（config.default.js）：
 *   bodyParser: {
 *       options: { jsonStrict: true },
 *       looseJson: {
 *           enabled: true,                 // 总开关，默认不启用
 *           match: [                       // 路由白名单：命中即放宽（旧行为，精确可控）
 *               { query: { mod: 'insurance', ctr: 'callback' } }
 *           ],
 *           exclude: [                     // 路由黑名单：优先级最高，命中即永不放宽
 *               { path: '/api/internal/report' }
 *           ],
 *           auto: false,                   // 内容自动识别：未命中 match 时按正文形态判断
 *                                          //   （默认 false；新渠道按需开启）
 *           patterns: [/^[A-Za-z0-9+/=_-]+$/], // auto 的密文字符集白名单
 *           minLength: 16,                 // auto 密文最小长度（JSON 标量不受此限）
 *           maxLength: 262144,             // 所有放宽正文的长度上限，防 DoS
 *           onFallback: (ctx, info) => {}  // 可观测钩子：放宽时回调，异常不影响解析
 *       }
 *   }
 *
 * 三层闸门（安全 / 性能 / 现有业务）：
 *   1. 路由闸门：不配置 match/auto 就不改变任何行为；exclude 命中即否决。
 *   2. 内容闸门：auto 模式下仅放行合法 JSON 标量或字符集受限的密文串，
 *      拒绝 HTML/脚本/控制字符/普通文本，首字符为 { 或 [ 一律交回原解析器。
 *   3. 资源闸门：maxLength 上限 + 单次线性扫描，无正则回溯。
 *
 * 默认不启用 looseJson，框架行为与升级前完全一致。
 */

const looseJsonParser = require('../tools/looseJsonParser.js');

const bodyParsersId = require.resolve('koa-body-parsers');

/**
 * 把宽松解析补丁装到 koa-body-parsers 的模块导出上（幂等）
 *
 * 注意：不能在模块顶层缓存 require.cache[bodyParsersId]，因为本中间件加载时
 * koa-body-parsers 往往还没被 koa-better-body 引入，缓存项此时是 undefined。
 * 必须在调用时先 require 一次再取缓存。
 *
 * @param {Object} options looseJson 配置项
 */
function applyLooseJson(options) {
    let current = require(bodyParsersId);
    let moduleCache = require.cache[bodyParsersId];

    if (!moduleCache || !current || current[looseJsonParser.PATCHED]) return;

    moduleCache.exports = looseJsonParser.wrapBodyParsers(current, options);
}

/**
 * 读取 bodyParser 配置：应用配置优先，其次框架全局配置
 * @param {Object} app koacrab 应用实例
 * @returns {Object}
 */
function readConf(app) {
    let conf = (app && app.conf && app.conf.bodyParser) ||
        (global.koacrab && global.koacrab.conf && global.koacrab.conf.bodyParser) || {};
    return conf && typeof conf === 'object' ? conf : {};
}

module.exports = function(app) {
    let conf = readConf(app);

    if (conf.looseJson && conf.looseJson.enabled !== false) {
        applyLooseJson(conf.looseJson);
    }

    // 必须在 applyLooseJson 之后加载：koa-better-body 内部会缓存 koa-body-parsers 的导出
    let koaBetterBody = require('koa-better-body');
    let options = conf.options && typeof conf.options === 'object' ? conf.options : {};

    return koaBetterBody(options);
};

module.exports.applyLooseJson = applyLooseJson;
module.exports.readConf = readConf;
module.exports.looseJsonParser = looseJsonParser;
