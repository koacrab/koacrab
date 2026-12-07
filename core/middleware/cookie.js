'use strict';
const crypto = require('crypto');

// 对内容做 HMAC-SHA256 签名，防止客户端伪造会话
function sign(value, secret) {
  return crypto.createHmac('sha256', secret).update(value).digest('base64').replace(/=+$/, '');
}

function encode(obj) {
  return Buffer.from(obj).toString("base64");
}

function decode(objstr) {
  let session = Buffer.from(objstr, "base64").toString();
  return JSON.parse(session);
}

// 防御性解码：畸形 cookie 内容不再导致 JSON.parse 抛异常崩溃
function safeDecode(objstr) {
  try {
    return decode(objstr);
  } catch (e) {
    return {};
  }
}

function getExpTime(day) {
  let exp = new Date();
  exp.setTime(exp.getTime() + (day * 1000 * 60 * 60 * 24));
  return exp.toGMTString();
}

module.exports =  function (opts = {}) {
  opts.key = opts.key || 'koacrab:sid';
  // 签名密钥：优先使用配置传入，其次环境变量 KOACRAB_SESSION_SECRET，默认值仅作开发兜底
  // 注意：更换密钥后所有旧会话 cookie 将失效（需重新建立会话）
  let secret = opts.secret || process.env.KOACRAB_SESSION_SECRET || 'koacrab-session-secret';

  return async function (ctx, next) {
    let sessionID = opts.key;
    let cookieValue = ctx.cookies.get(sessionID) || '';
    let sessionObject = {};

    // cookie 格式为 base64.签名：签名校验通过才解析内容，无签名/伪造/畸形一律视为空会话
    let parts = cookieValue.split('.');
    if (parts.length === 2 && sign(parts[0], secret) === parts[1]) {
      sessionObject = safeDecode(parts[0]);
    }

    ctx.session = sessionObject;
    await next();
    if (ctx.session === null) {
      ctx.cookies.set(sessionID, '', {
        expires: new Date(getExpTime(-1))
      });
    } else {
      let content = encode(JSON.stringify(ctx.session));
      ctx.cookies.set(sessionID, content + '.' + sign(content, secret), {
        expires: new Date(getExpTime(opts.expires || 7)),
        path: opts.path || '/',
        httpOnly: true // 禁止前端 JS 读取，降低 XSS 窃取会话的风险
      });
    }
  }
}
