/***
 *      _  __                    ___                    _
 *     | |/ /    ___    __ _    / __|     _ _   __ _   | |__
 *     | ' <    / _ \  / _` |  | (__     | '_| / _` |  | '_ \
 *     |_|\_\   \___/  \__,_|   \___|   _|_|_  \__,_|  |_.__/
 *    _|"""""|_|"""""|_|"""""|_|"""""|_|"""""|_|"""""|_|"""""|
 *    "`-0-0-'"`-0-0-'"`-0-0-'"`-0-0-'"`-0-0-'"`-0-0-'"`-0-0-'
 */

// http://patorjk.com/software/taag/#p=testall&c=c&f=Graffiti&t=KoaCrab
const Koa = require('koa');
const path = require('path');
const fs = require('fs');
const debug = require('debug')('koacrab');
const convert = require('koa-convert');
const config = require('./config/index.js');
const pkg = require('../package.json');
const middleware = require('./middleware/index.js');
const extend = require('./extend/index.js');
const color = require('cli-color');
const statics = require('koa-static');
const helps = require('./tools/utils');
const als = require('./lib/als.js');
const aliasPlugin = require('./lib/alias');

module.exports = class Application extends Koa {
  constructor(options = {}) {
    super();

    global.koacrab = pkg;
	
	// 加载路径别名插件
    if (options.aliases) {
      aliasPlugin({ aliases: options.aliases });
    }

    this.middlewares = [];
    this.ext = {};
    this.koacrab = koacrab.koa = new Koa();

    // this.koacrab.proxy = true;
    // 项目运行的根路径
    this.root = process.cwd();
    this.conf = this.loadConf(this.root);
    this.port = this.conf.port || config.port;
    this.conf.errorEmail = Object.assign({}, config.errorEmail, this.conf.errorEmail);

    // 全局配置文件
    koacrab.conf = this.conf;
  }

  init() {
    this.errors();

    // 把默认的中间件注册到系统里
    middleware(this);
    // 把扩展注册到系统里
    extend(this);

    for (let item of this.middlewares) {
      this.use(item(this));
    }

    this.use(statics(this.root + '/theme/home/'));

    this.printChart();

    this.run(this.port);
  }

  // 使用koa的中间件
  use(middleware) {
    this.koacrab.use(convert(middleware));
  }

  errors() {
    // 监控错误日志
    let _this = this;

    this.koacrab.on('error', function (err, ctx) {
      // debug('捕获error：' + err);
	  let routerStr = _this.handleRouter();
	  let errStr = _this.handleError(err);
	  console.log('捕获error：' + routerStr + errStr)

      // 在这里处理异常数据
      ctx.status = 200;
      ctx.body = err.message;
	  let originalUrl = ctx.originalUrl || ctx.request.url;
	  let method = ctx.request.method;
	  let header = JSON.stringify(ctx.request.header);
	  let query = ctx.request.query;
	  let fields = ctx.request.fields;
	  let params = method === 'GET' ? JSON.stringify(query) : JSON.stringify(fields);

      // 异常发生时间：每次触发时实时获取，避免误用服务启动时间
	  let time = helps.formatDate('', 'yyyy-MM-dd hh:mm:ss');

      // 邮件提醒
      let errorEmail = _this.conf.errorEmail;
      errorEmail.subject = _this.conf.errorEmail.fromName + '(error)';
      errorEmail.html = `
      时间：${time}<br />
	  路由：${originalUrl} | ${method}<br />
	  头部：${header}<br />
	  参数：${params}<br />
      异常：${err.stack}<br/>
      `;
      helps.sendMail(errorEmail);
    });

    // 捕获promise reject错误
    process.on('unhandledRejection', function (reason, promise) {
      // 异常发生时间：每次触发时实时获取，避免误用服务启动时间
      let time = helps.formatDate('', 'yyyy-MM-dd hh:mm:ss');

      // 邮件提醒
      let errorEmail = _this.conf.errorEmail;
      errorEmail.subject = _this.conf.errorEmail.fromName + '(promise)';
      errorEmail.html = `
      时间：${time}<br />
      异常：${promise}<br/>${reason}<br/>
      `;
      helps.sendMail(errorEmail);
      debug('unhandledRejection异常：', reason);
    });

    // 捕获未知错误
    process.on('uncaughtException', function (err) {
      debug(err)

      // 端口冲突处理：最多重试 PORT_RETRY_MAX 次，避免端口无限自增
      if (err && err.message && err.message.indexOf(' EADDRINUSE ') > -1) {
        _this._portRetryCount = (_this._portRetryCount || 0) + 1;

        if (_this._portRetryCount > PORT_RETRY_MAX) {
          console.error(`koacrab: 端口冲突重试已达${PORT_RETRY_MAX}次上限，进程退出`);
          exitWithError(_this, err, 'port-in-use');
          return;
        }

        _this.port += 1;

        _this.printChart();
        _this.run(_this.port);
        return;
      }

      // 其他未知错误：先发送异常邮件再退出，避免严重错误无任何通知
      console.error('koacrab: uncaughtException：' + (err && err.stack || err));
      exitWithError(_this, err, 'uncaught-exception');
    });

    // 捕捉中间件错误
    this.koacrab.use(async function (ctx, next) {
      try {
        await next();
      } catch (err) {
        // debug('中间件错误：' + err);
        // throw err;
        ctx.app.emit('error', err, ctx);
      }
    });
  }

  // 输出error
  handleError(error){
    let result = '';
    for(let i in error){
      result += `${i}: ${error[i]}<br />`
    }

    if(error.stack){
      result += `<br />stack:${error.stack}`
    }

    return result;
  }

  // 输出当前路由及参数
  handleRouter(){
    // 优先从请求级存储（ALS）读取当前请求的路由信息，避免并发请求时全局变量互相覆盖导致信息错乱
    let store = als.getStore() || {};
    let router = store['router'] || koacrab['router'] || {};
    let params = (store['router'] && store['router']['parm']) || koacrab['params'] || {};
    let result = '';
    result = `router: mod=${router.mod}&ctr=${router.ctr}&act=${router.act}<br />params: `;

    for(let i in params){
      result += `${i}=${params[i]}&`
    }

    result += '<br />'

    return result;
  }

  // 运行
  run(...args) {
    this.koacrab.listen(...args);

    console.log((process.env.KOACRAB_ENV || 'default') + ': app running on port ' + args[0]);
  }

  // 注册中间件
  regMiddleware(middleware) {
    this.middlewares.push(middleware);
  }

  // 注册中间件
  regExtend(name, ext) {
    this.ext[name] = ext(koacrab);
    koacrab.ext = this.ext;
  }

  // 读取配置
  getConf(name) {
    return this.conf[name];
  }

  // 设置配置
  setConf(name, value) {
    return this.conf[name] = value;
  }

  // 输出字符
  printChart() {
    let str = `
  ***************************************************************
  *                                                             *
  *    _  __                    ___                    _        *
  *   | |/ /    ___    __ _    / __|     _ _   __ _   | |__     *
  *   | ' <    / _ \\  / _' |  | (__     | '_| / _' |  | '_ \\    *
  *   |_|\\_\\   \\___/  \\__,_|   \\___|   _|_|_  \\__,_|  |_.__/    *
  *  _|"""""|_|"""""|_|"""""|_|"""""|_|"""""|_|"""""|_|"""""|   *
  *  "'-0-0-'"'-0-0-'"'-0-0-'"'-0-0-'"'-0-0-'"'-0-0-'"'-0-0-'   *
  *                                                             *
  *                                                             *
  ***************************************************************
    `;
    console.log(color.green(str));
  }

  // 加载配置文件，默认是config.default.js
  loadConf(rootPath) {
    let dirs = rootPath + '/config/'
    let env = process.env.KOACRAB_ENV || 'default';

    let pathArr = ['default'];
    if (env) {
      pathArr.push(env);
    }

    let content = {};
    for (let i = 0; i < pathArr.length; i++) {
      let fileName = pathArr[i];
      let filePath = dirs + `config.${fileName}.js`;

      if (fs.existsSync(filePath)) {
        let tempObj = require(filePath);
        content = Object.assign(content, tempObj);
      }
    }

    return content;
  }
};

// 端口冲突时的最大重试次数
const PORT_RETRY_MAX = 10;

// 未知错误退出前发送异常邮件，等邮件交由 SMTP 处理完毕后再退出进程
function exitWithError(_this, err, type) {
  try {
    let time = helps.formatDate('', 'yyyy-MM-dd hh:mm:ss');
    let errorEmail = _this.conf.errorEmail;
    errorEmail.subject = _this.conf.errorEmail.fromName + `(${type})`;
    errorEmail.html = `
    时间：${time}<br />
    进程：${process.pid}<br />
    异常：${err && err.stack || err}<br/>
    `;

    helps.sendMail(errorEmail).then(() => {
      // 邮件已交由 SMTP 处理，稍作缓冲后退出
      setTimeout(() => process.exit(1), 500);
    }).catch(() => {
      process.exit(1);
    });
  } catch (e) {
    // 邮件发送出错时也必须保证退出，避免进程卡死在异常状态
    process.exit(1);
  }
}
