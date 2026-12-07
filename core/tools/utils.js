'use strict';

const net = require('net');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const nodemailer = require("nodemailer");

const {
  isArray,
  isBoolean,
  isNull,
  isNullOrUndefined,
  isNumber,
  isString,
  isSymbol,
  isUndefined,
  isRegExp,
  isObject,
  isDate,
  isError,
  isFunction,
  isPrimitive,
  isBuffer
} = require('core-util-is');

const isIP = net.isIP;
const isIPv4 = net.isIPv4;
const isIPv6 = net.isIPv6;

// 邮件 transporter 缓存：同一 SMTP 账号复用同一个 transporter，避免每次发信都新建连接
const _mailTransporters = {};

// 异常邮件限流状态（模块级）：
// _mailFingerprintLog 记录每个错误指纹最近一次发送时间，相同错误在窗口内只发一次
// _mailWindowCount/_mailWindowStart 为全局限流窗口计数，防止多种不同错误同时爆发时邮件轰炸
const MAIL_FINGERPRINT_WINDOW = 10 * 60 * 1000; // 相同内容邮件的去重窗口：10 分钟
const MAIL_WINDOW_LIMIT = 5;                    // 全局限流窗口内最多发送的邮件数
const MAIL_WINDOW_MS = 60 * 1000;               // 全局限流窗口时长：60 秒
const _mailFingerprintLog = {};
let _mailWindowCount = 0;
let _mailWindowStart = 0;

module.exports = {
  isArray,
  isBoolean,
  isNull,
  isNullOrUndefined,
  isNumber,
  isString,
  isSymbol,
  isUndefined,
  isRegExp,
  isObject,
  isDate,
  isError,
  isFunction,
  isPrimitive,
  isBuffer,
  isIP,
  isIPv4,
  isIPv6,
  // 检测控制器是否为私有
  checkAct: function (name) {
    if (name && name.substr(0, 1) === '_') {
      return false;
    }

    return true;
  },

  readDirSync: function (dir, type) {
    let children = {};

    let read = function (dir, type) {
      fs.readdirSync(dir).forEach(function (filename) {
        let filePath = dir + "/" + filename;
        let stat = fs.statSync(filePath);
        let tempObj = {};

        if (stat && stat.isDirectory()) {
          read(filePath, filename);
        } else {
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

    // 修复：此处原先缺少 return，导致调用方永远拿到 undefined
    return read(dir, type);
  },

  log(log, type = 'log') {
    if (typeof log === 'string') {
      console[type](`[${new Date()}] [koacrab] ${log}`);
    } else {
      const msg = log.stack || log.toString();
      console[type]();
      console[type](msg);
      console[type]();
    }
  },

  // 发送邮件 email,text,html,subject
  sendMail(options = {}) {
    let { smtp, from, fromName, pwd, defaultEmail, port, subject, text, html } = options;
    let toMail = defaultEmail || '';

    if (!from) {
      // console.log('请输入from邮箱');
      return false;
    }

    if (!toMail) {
      // console.log('请输入to邮箱');
      return false;
    }

    let mailOptions = {
      from: `${fromName} <${from}>`, // 发送者
      to: toMail, // 接受者,可以同时发送多个,以逗号隔开
      subject: subject || '无标题', // 标题
    };
    if (options.text) {
      mailOptions.text = text;// 文本
    }
    if (options.html) {
      mailOptions.html = html;// html,如果有html内容，则会覆盖text
    }

    // ---- 限流：防止异常爆发时邮件轰炸 ----
    // 1) 指纹去重：相同发送账号+标题+内容的邮件，在指纹窗口内只发一次
    let fingerprint = crypto.createHash('md5').update(`${from}|${subject || ''}|${text || ''}|${html || ''}`).digest('hex');
    let now = Date.now();
    if (_mailFingerprintLog[fingerprint] && (now - _mailFingerprintLog[fingerprint]) < MAIL_FINGERPRINT_WINDOW) {
      console.log(`koacrab: 邮件已限流跳过（${MAIL_FINGERPRINT_WINDOW / 1000}秒内相同内容已发送过）：${subject || '无标题'}`);
      return Promise.resolve({ error: 0, reason: '相同内容邮件已发送过，本次已跳过', result: '' });
    }

    // 2) 全局窗口限流：窗口期内最多 MAIL_WINDOW_LIMIT 封，不同错误同时爆发时也只保留前几封
    if ((now - _mailWindowStart) > MAIL_WINDOW_MS) {
      _mailWindowStart = now;
      _mailWindowCount = 0;
    }
    if (_mailWindowCount >= MAIL_WINDOW_LIMIT) {
      console.log(`koacrab: 邮件已限流跳过（${MAIL_WINDOW_MS / 1000}秒窗口内已达${MAIL_WINDOW_LIMIT}封上限）：${subject || '无标题'}`);
      return Promise.resolve({ error: 0, reason: '异常邮件触发全局限流，本次已跳过', result: '' });
    }

    // ---- transporter 复用：同一 SMTP 账号（host+账号+端口）只创建一次 ----
    // nodemailer 默认非 pool 模式下每次发信独立建立连接、发完自动关闭，复用对象即可，无需 close
    let transporterKey = `${smtp}|${from}|${port || 465}`;
    if (!_mailTransporters[transporterKey]) {
      _mailTransporters[transporterKey] = nodemailer.createTransport({
        host: smtp,
        secure: true, // 使用 SSL
        secureConnection: true, // 使用 SSL，是否使用TLS，true，端口为465，否则其他或者568
        port: port || 465, // SMTP 端口
        newline: "windows",
        logger: false,
        auth: {
          user: from,
          pass: pwd //授权码,通过QQ获取
        }
      });
    }
    let transporter = _mailTransporters[transporterKey];

    return new Promise((resolve, reject) => {
      transporter.sendMail(mailOptions, (err, info) => {
        if (err) {
          resolve({
            error: 1,
            reason: `发送${toMail}的邮件失败`,
            result: err
          })

          console.log(`koacrab: 发送${toMail}的异常邮件失败`);
        } else {
          // 发送成功才记录指纹时间与窗口计数，保证失败后相同错误仍可重试
          _mailFingerprintLog[fingerprint] = Date.now();
          _mailWindowCount++;

          resolve({
            error: 0,
            reason: '发送成功',
            result: info || ''
          })
        }
      });

    }).catch(err => console.log(err))
  },
  formatDate(timestamp, fmt) {
    let jsdate = ((timestamp) ? new Date(timestamp) : new Date());

    let o = {
      "M+": jsdate.getMonth() + 1, //月份   
      "d+": jsdate.getDate(), //日   
      "h+": jsdate.getHours(), //小时   
      "m+": jsdate.getMinutes(), //分   
      "s+": jsdate.getSeconds(), //秒   
      "q+": Math.floor((jsdate.getMonth() + 3) / 3), //季度   
      "S": jsdate.getMilliseconds() //毫秒   
    };
    if (/(y+)/.test(fmt)) fmt = fmt.replace(RegExp.$1, (jsdate.getFullYear() + "").substr(4 - RegExp.$1.length));
    for (let k in o)
      if (new RegExp("(" + k + ")").test(fmt)) fmt = fmt.replace(RegExp.$1, (RegExp.$1.length == 1) ? (o[k]) : (("00" + o[k]).substr(("" + o[k]).length)));
    return fmt;
  }
};


