'use strict'
/**
 * 代理中间件
 * https://zkeyword.com/post/request-promise/
 */

const request = require('request-promise');

module.exports = function() {
  return async function proxy(ctx, next) {
    if (ctx.proxy) return await next();

    ctx.proxy = function(p) {
      let defaultParams = {
        method: 'GET',
        headers: {},
        body: {},
        url: ''
      };
      let options = Object.assign({}, defaultParams, p);

      // 修复：原代码失败时只打日志不 reject，导致调用方的 Promise 永久悬挂、接口超时
      // 现在失败时 reject，异常沿 async 链向上传播，由框架错误捕获中间件统一处理
      return request(options).catch(err => {
        console.error('middleware load data error: ', err && err.stack || err);
        return Promise.reject(err);
      });
    };

    await next();
  }
}

function handleHeader(header) {
  if (!header) {
    return
  }
  for (var attr in header) {
    var trim = attr.trim()
    if (trim.toLowerCase() == 'content-length') {
      delete header[attr]
    } else if (trim != attr) {
      header[trim] = header[attr]
      delete header[attr]
    }
  }
  return header
}
