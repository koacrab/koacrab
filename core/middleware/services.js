'use strict'
/**
 * 模型中间件
 */
const fs = require('fs');
const path = require('path');
const config = require('../config/index.js');
// const debug = require('debug')('koacrab:services');

module.exports = function () {
  return function services(ctx, next) {

    // ctx.services = Object.assign(ctx, loadServices());
    ctx.services = loadServices(ctx);

    global.koacrab['services'] = ctx.services;

    return next();
  }
};

// 服务文件路径缓存：文件路径在运行期间不变，只在首次加载时扫盘
// 注意：服务实例仍每请求重新创建，因为部分服务的构造函数可能持有请求级状态（如 ai/chat 的 mcpUserId），不能跨请求共享
let servicePaths = null;

// 加载控制器
function loadServices(ctx) {
  // 模型缓存
  let services = {};
  if (servicePaths === null) {
    servicePaths = readDirSync(process.cwd() + '/' + config.services || 'services');
  }
  let tempObj = {};

  // 实例化
  // for (let item of Object.keys(pathObj)) {
  //   try {

  //     // tempObj[item] = new (require(pathObj[item]));
  //     tempObj[item] = require(pathObj[item]);
  //     if(typeof tempObj[item] === 'function'){
  //       tempObj[item] = new tempObj[item](ctx);
  //     }
  //     Object.assign(services, tempObj);
  //   } catch (err) {
  //     debug('services：' + item, err);
  //   }
  // }

  for (let item of Object.keys(servicePaths)) {
    // tempObj[item] = require(pathObj[item]);
    try {
      tempObj[item] = new (require(servicePaths[item]));
      Object.assign(services, tempObj);
    } catch (err) {
      console.log(`加载service模块失败：${item}`);
      console.log('错误信息:', err.message || err);
      console.log('堆栈:', err.stack);
    }
  }

  return services;
}

// 读取控制器目录
let children = {};

function readDirSync(dir, type) {
  fs.readdirSync(dir).forEach(function (filename) {
    let filePath = dir + "/" + filename;
    let stat = fs.statSync(filePath);
    let tempObj = {};

    if (stat && stat.isDirectory()) {
      readDirSync(filePath, filename);
    } else {
      let ext = filename.substring(filename.lastIndexOf('.') + 1);
      if (ext !== 'js') {
        return;
      }
      let baseName = '';
      if (type) {
        baseName = type + '/' + path.basename(filename, '.js');
      } else {
        baseName = path.basename(filename, '.js');
      }

      tempObj[baseName] = filePath;
      Object.assign(children, tempObj);
    }
  });

  return children;
}
