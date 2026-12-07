'use strict';

/**
 * 框架级 looseJson 能力单元测试
 * 运行：node --test test/bodyParser.looseJson.test.js
 *
 * 用复刻 koa-body-parsers 严格检查行为的内存实现做基准，不启动真实服务。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const parser = require('../core/tools/looseJsonParser.js');

// 复刻 koa-body-parsers@3.1.0 的 request._parse_json（与 node_modules 内实现一致）
function makeOriginExtension() {
    const request = {
        text() {
            return Promise.resolve(this.__rawText);
        },
        json() {
            return this.text().then((text) => this._parse_json(text));
        },
        _parse_json: function (text) {
            if (this.app.jsonStrict !== false) {
                text = text.trim();
                const first = text[0];
                if (first !== '{' && first !== '[') {
                    const err = new Error('only json objects or arrays allowed');
                    err.status = 400;
                    throw err;
                }
            }
            try {
                return JSON.parse(text);
            } catch (err) {
                const e = new Error('invalid json received');
                e.status = 400;
                throw e;
            }
        }
    };

    return function extension(target) {
        Object.keys(request).forEach((key) => { target.request[key] = request[key]; });
        return target;
    };
}

function makeTarget(ctx, rawText) {
    return {
        request: {
            __rawText: rawText,
            app: { jsonStrict: true },
            ctx: ctx
        }
    };
}

const CALLBACK_CTX = {
    path: '/api2',
    method: 'POST',
    query: { mod: 'insurance', ctr: 'callback', act: 'receive' }
};
const OTHER_CTX = {
    path: '/api2',
    method: 'POST',
    query: { mod: 'badminton', ctr: 'against', act: 'createAgainst' }
};
const INSURANCE_RULE = { query: { mod: 'insurance', ctr: 'callback' } };
const BARE_BASE64 = 'T2R5bGFuZE9sZE1hbg==';

function patchedTarget(ctx, rawText, options) {
    let target = makeTarget(ctx, rawText);
    parser.wrapBodyParsers(makeOriginExtension(), options)(target);
    return target;
}

test('命中规则 + 纯 base64 密文：原样返回文本，不再 400', async () => {
    let target = patchedTarget(CALLBACK_CTX, BARE_BASE64, { match: [INSURANCE_RULE] });
    assert.equal(await target.request.json(), BARE_BASE64);
});

test('命中规则 + 带引号 JSON 字符串：解析出字符串值', async () => {
    let target = patchedTarget(CALLBACK_CTX, '"abc=="', { match: [INSURANCE_RULE] });
    assert.equal(await target.request.json(), 'abc==');
});

test('命中规则 + 数字字面量：解析出数字', async () => {
    let target = patchedTarget(CALLBACK_CTX, '123', { match: [INSURANCE_RULE] });
    assert.equal(await target.request.json(), 123);
});

test('命中规则 + JSON 对象：走框架原路径正常解析', async () => {
    let target = patchedTarget(CALLBACK_CTX, '{"req":"YWJj","sign":"c2ln"}', { match: [INSURANCE_RULE] });
    assert.deepEqual(await target.request.json(), { req: 'YWJj', sign: 'c2ln' });
});

test('命中规则 + 花括号开头非法 JSON：保持框架原行为 400', async () => {
    let target = patchedTarget(CALLBACK_CTX, '{bad json', { match: [INSURANCE_RULE] });
    await assert.rejects(
        () => target.request.json(),
        (err) => err.status === 400 && err.message === 'invalid json received'
    );
});

test('未命中规则 + 纯文本：保持框架原行为 400', async () => {
    let target = patchedTarget(OTHER_CTX, BARE_BASE64, { match: [INSURANCE_RULE] });
    await assert.rejects(
        () => target.request.json(),
        (err) => err.status === 400 && err.message === 'only json objects or arrays allowed'
    );
});

test('未命中规则 + JSON 对象：正常解析', async () => {
    let target = patchedTarget(OTHER_CTX, '{"a":1}', { match: [INSURANCE_RULE] });
    assert.deepEqual(await target.request.json(), { a: 1 });
});

test('enabled=false 时不放宽', async () => {
    let target = patchedTarget(CALLBACK_CTX, BARE_BASE64, {
        enabled: false,
        match: [INSURANCE_RULE]
    });
    await assert.rejects(
        () => target.request.json(),
        (err) => err.status === 400 && err.message === 'only json objects or arrays allowed'
    );
});

test('path + method 规则命中', async () => {
    let rule = { path: '/api2', method: 'post' };
    let target = patchedTarget(CALLBACK_CTX, BARE_BASE64, { match: [rule] });
    assert.equal(await target.request.json(), BARE_BASE64);
});

test('path 不匹配时不放宽', async () => {
    let rule = { path: '/api' };
    let target = patchedTarget(CALLBACK_CTX, BARE_BASE64, { match: [rule] });
    await assert.rejects(() => target.request.json(), (err) => err.status === 400);
});

test('when 函数规则命中', async () => {
    let target = patchedTarget(OTHER_CTX, BARE_BASE64, {
        match: [],
        when: (ctx) => ctx.query.ctr === 'against'
    });
    assert.equal(await target.request.json(), BARE_BASE64);
});

test('空规则不生效（避免误配全站放宽）', () => {
    assert.equal(parser.matchOne(CALLBACK_CTX, {}), false);
    assert.equal(parser.shouldLooseParse(CALLBACK_CTX, { match: [{}] }), false);
});

test('重复包装幂等，且透传原扩展返回值', () => {
    let extension = makeOriginExtension();
    let once = parser.wrapBodyParsers(extension, { match: [INSURANCE_RULE] });
    let twice = parser.wrapBodyParsers(once, { match: [INSURANCE_RULE] });

    assert.equal(twice, once);

    let target = makeTarget(CALLBACK_CTX, '{}');
    assert.equal(twice(target), target);
    assert.equal(typeof target.request._parse_json, 'function');
});

test('未命中规则的多个规则项，任一命中即可放宽', () => {
    let options = { match: [{ path: '/nope' }, INSURANCE_RULE] };
    assert.equal(parser.shouldLooseParse(CALLBACK_CTX, options), true);
    assert.equal(parser.shouldLooseParse(OTHER_CTX, options), false);
});

// ============ 内容自动识别（auto）与安全闸门 ============

test('auto 开启：未命中路由的合法 base64 密文自动兼容', async () => {
    let target = patchedTarget(OTHER_CTX, BARE_BASE64, { auto: true });
    assert.equal(await target.request.json(), BARE_BASE64);
});

test('auto 关闭：未命中路由的密文仍 400', async () => {
    let target = patchedTarget(OTHER_CTX, BARE_BASE64, { match: [INSURANCE_RULE] });
    await assert.rejects(() => target.request.json(), (err) => err.status === 400);
});

test('auto 开启：hex 摘要串自动兼容', () => {
    let hex = 'a'.repeat(40);
    let r = parser.inspectBody(hex, parser.normalizeOptions({ auto: true }));
    assert.equal(r.safe, true);
    assert.equal(r.kind, 'cipher');
});

test('auto 开启：合法 JSON 标量自动解析出值', () => {
    let r = parser.inspectBody('"abc=="', parser.normalizeOptions({ auto: true }));
    assert.equal(r.safe, true);
    assert.equal(r.kind, 'json-scalar');
    assert.equal(r.value, 'abc==');
});

test('内容闸门拒绝：HTML/脚本注入体不兼容', () => {
    let r = parser.inspectBody('<script>alert(1)</script>' + 'a'.repeat(40), parser.normalizeOptions({ auto: true }));
    assert.equal(r.safe, false);
    assert.equal(r.reason, 'unrecognized-body');
});

test('内容闸门拒绝：含空格与普通文本的正文不兼容', () => {
    let r = parser.inspectBody('hello world this is a plain text payload', parser.normalizeOptions({ auto: true }));
    assert.equal(r.safe, false);
});

test('资源闸门：超过 maxLength 的正文拒绝', () => {
    let opt = parser.normalizeOptions({ auto: true, maxLength: 32 });
    let r = parser.inspectBody('A'.repeat(64), opt);
    assert.equal(r.safe, false);
    assert.equal(r.reason, 'over-max-length');
});

test('资源闸门：低于 minLength 的正文拒绝', () => {
    let opt = parser.normalizeOptions({ auto: true, minLength: 32 });
    let r = parser.inspectBody('abc123', opt);
    assert.equal(r.safe, false);
    assert.equal(r.reason, 'under-min-length');
});

test('exclude 黑名单优先级最高：即使 match 命中也不放宽', async () => {
    let target = patchedTarget(CALLBACK_CTX, BARE_BASE64, {
        match: [INSURANCE_RULE],
        exclude: [INSURANCE_RULE]
    });
    await assert.rejects(() => target.request.json(), (err) => err.status === 400);
});

test('exclude 黑名单优先级最高：即使 auto 命中也不放宽', () => {
    let decision = parser.shouldLooseParseWithBody(CALLBACK_CTX, BARE_BASE64, {
        auto: true,
        exclude: [INSURANCE_RULE]
    });
    assert.equal(decision.allow, false);
    assert.equal(decision.routeReason, 'excluded');
});

test('首字符为 { 的对象正文：auto 开启也交回原解析器（非法对象仍 400）', async () => {
    let target = patchedTarget(CALLBACK_CTX, '{bad json', { auto: true, match: [INSURANCE_RULE] });
    await assert.rejects(
        () => target.request.json(),
        (err) => err.status === 400 && err.message === 'invalid json received'
    );
});

test('可观测回调：放宽时收到 routeReason 与长度', async () => {
    let seen = [];
    let target = patchedTarget(CALLBACK_CTX, BARE_BASE64, {
        match: [INSURANCE_RULE],
        onFallback: (ctx, info) => seen.push(info)
    });
    await target.request.json();
    assert.equal(seen.length, 1);
    assert.equal(seen[0].routeReason, 'match');
    assert.equal(seen[0].length, BARE_BASE64.length);
});

test('可观测回调：未放宽时不触发', async () => {
    let seen = [];
    let target = patchedTarget(OTHER_CTX, BARE_BASE64, {
        match: [INSURANCE_RULE],
        onFallback: (ctx, info) => seen.push(info)
    });
    await assert.rejects(() => target.request.json(), (err) => err.status === 400);
    assert.equal(seen.length, 0);
});

test('可观测回调自身抛错不影响解析', async () => {
    let target = patchedTarget(CALLBACK_CTX, BARE_BASE64, {
        match: [INSURANCE_RULE],
        onFallback: () => { throw new Error('observer down'); }
    });
    assert.equal(await target.request.json(), BARE_BASE64);
});

test('非法 pattern 被忽略，回退到默认白名单', () => {
    let opt = parser.normalizeOptions({ patterns: ['[unclosed'] });
    assert.equal(opt.patterns.length, 2);
    assert.equal(opt.patterns[0], parser.DEFAULT_PATTERN);
});
