// 生成 Qoder Sites 的公开目录 dist/（只包含需要发布的静态文件）
'use strict';

const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, 'dist');
const ASSETS = ['index.html', 'manifest.webmanifest', 'sw.js', 'css', 'js', 'icons'];

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
for (const name of ASSETS) {
  fs.cpSync(path.join(__dirname, name), path.join(OUT, name), { recursive: true });
}
console.log('dist ready:', ASSETS.join(', '));
