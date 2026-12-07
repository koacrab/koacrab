'use strict';

const fs = require('fs');
const config = require('../config/extend.js');

module.exports = function(app) {
  let filePath = '';
  let extend = [];

  if (config) {
    for (let item in config) {
      filePath = `${item}.js`;

      if (config[item] && config[item]['status'] && fs.existsSync(__dirname + '/' + filePath)) {
        extend.push(item);
        app.regExtend(item, require('./' + filePath));
      }
    }
  } else {
    fs.readdirSync(__dirname).forEach((item) => {
      filePath = `${item}.js`;

      if (config[item] && config[item]['status'] && fs.existsSync(__dirname + '/' + filePath)) {
        extend.push(item);
        app.regExtend(item, require(filePath));
      }
    });
  }

  // 获取项目的扩展（目录不存在时跳过，避免启动崩溃）
  let extendDir = process.cwd() + '/extend/';

  if (fs.existsSync(extendDir)) {
    fs.readdirSync(extendDir).forEach(function(filename) {
      let filePath = extendDir + "/" + filename;
      let stat = fs.statSync(filePath);

      if (stat && stat.isDirectory()) {
        // 修复：原代码误用未定义的 walk，遇到子目录必然崩溃，改为递归加载子目录中的文件
        walkExtend(filePath, app);
      } else {
        require(filePath)(app);
      }
    });
  }

  console.log(`本次运行依次加载了${extend.length}个扩展，分别为：` + extend);
};

// 递归加载目录下的全部扩展文件
function walkExtend(dir, app) {
  fs.readdirSync(dir).forEach(function(filename) {
    let filePath = dir + '/' + filename;
    let stat = fs.statSync(filePath);

    if (stat && stat.isDirectory()) {
      walkExtend(filePath, app);
    } else {
      require(filePath)(app);
    }
  });
}
