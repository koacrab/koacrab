'use strict'
/**
 * 模型中间件
 */
const fs = require('fs');
const path = require('path');
const config = require('../config/index.js');

module.exports = function () {
  return function models(ctx, next) {
    // ctx.models = Object.assign(ctx, loadModel());
    ctx.models = loadModel();

    global.koacrab['models'] = ctx.models;

    return next();
  }
};

// 模型文件路径缓存：文件路径在运行期间不变，只在首次加载时扫盘
// 注意：模型实例仍每请求重新创建，因为部分模型/服务的构造函数可能持有请求级状态，不能跨请求共享
let modelPaths = null;

// 加载控制器
function loadModel() {
  // 模型缓存
  let models = {};
  if (modelPaths === null) {
    modelPaths = readDirSync(process.cwd() + '/' + config.models || 'models');
  }
  let tempObj = {};

  for (let item of Object.keys(modelPaths)) {

    try {
      tempObj[item] = new (require(modelPaths[item])); // 直接初始化
      Object.assign(models, tempObj);
    } catch (err) {
      console.log(`加载model模块失败：${item}`);
      console.log('错误信息:', err.message || err);
      console.log('堆栈:', err.stack);
    }
  }

  return models;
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
