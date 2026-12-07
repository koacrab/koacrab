'use strict'
/**
 * 模型中间件
 */
const fs = require('fs');
const path = require('path');
const config = require('../config/index.js');

// 配置加载缓存：配置文件在运行期间不会变化，只在首次请求时加载一次，避免每请求同步扫盘
let confCache = null;

module.exports = function() {
  return function config(ctx, next) {
    if (confCache === null) {
      confCache = loadConf(process.cwd());
    }
    ctx.config = Object.assign({}, config, confCache);

    return next();
  }
};

// 加载配置文件
function loadConf(dir) {
  let children = {};
  let dirs = dir + '/config/'

  fs.readdirSync(dirs).forEach(function(filename) {
    let ext = filename.substring(filename.lastIndexOf('.') + 1);
    if (ext !== 'js') {
      return;
    }
    let baseName = path.basename(filename, '.config.js');
    let filePath = dirs + "/" + filename;
    let stat = fs.statSync(filePath);
    let tempObj = {};

    if (stat && stat.isDirectory()) {
      // 修复：原代码误用未定义的 walk 且对象没有 concat 方法，遇到子目录必然崩溃，改为递归加载子目录中的 js 文件
      Object.assign(children, readConfDir(filePath));
    } else {
      tempObj[baseName] = require(filePath);
      Object.assign(children, tempObj);
    }
  });

  return children;
}

// 递归读取目录下的全部 js 配置文件
function readConfDir(dir) {
  let children = {};

  fs.readdirSync(dir).forEach(function(filename) {
    let ext = filename.substring(filename.lastIndexOf('.') + 1);
    if (ext !== 'js') {
      return;
    }
    let filePath = dir + '/' + filename;
    let stat = fs.statSync(filePath);
    let tempObj = {};

    if (stat && stat.isDirectory()) {
      Object.assign(children, readConfDir(filePath));
    } else {
      tempObj[path.basename(filename, '.config.js')] = require(filePath);
      Object.assign(children, tempObj);
    }
  });

  return children;
}
