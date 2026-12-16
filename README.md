# 轻食记（qingshiji）

一个薄荷健康风格的饮食热量记录 **PWA**，支持拍照/文字识别食物、自定义食物库、每日摄入规划、运动消耗与热量缺口计算，并提供注册登录与多设备云同步。iPhone 可通过 Safari「添加到主屏幕」作为独立 App 使用。

## 功能特性

- **热量圆环**：今日剩余热量 = 预算 − 摄入 + 运动消耗，超支变红
- **三大营养素**：碳水 / 蛋白质 / 脂肪 进度条
- **餐次记录**：早餐 / 午餐 / 晚餐 / 加餐，可删除明细
- **三种添加方式**：
  - 🤖 算热量（一句话描述，自动匹配内置库估算）
  - ✏️ 自定义食物（自定义热量与营养素，可保存到个人库）
  - 📷 拍照识别（内置库匹配，演示模式）
- **内置数据**：176 种中餐食物热量库 + 22 种运动 MET 代谢当量
- **每日规划**：直接设定预算，或按性别/年龄/身高/体重/活动量自动计算（Mifflin-St Jeor 公式）
- **基础代谢**：填身体数据自动估算，也可手动填写覆盖
- **热量缺口**：外显计算公式与减脂建议（推荐 300~500 千卡）
- **谭成义营养素计算法**（三个月减脂版）公式说明
- **注册登录**：多用户数据隔离，换设备登录自动同步
- **PWA**：可添加到主屏、Service Worker 离线缓存
- 日期切换（周历 + 日历）、近 7 日统计、饮食建议、数据导出 JSON

## 技术栈

| 层 | 技术 |
| --- | --- |
| 前端 | 原生 HTML / CSS / JavaScript（无框架） |
| 后端 | Node.js（原生 `http`，无框架依赖） |
| 数据库 | Supabase（PostgreSQL，通过 PostgREST REST API 访问） |
| 部署 | Trae 部署平台（FunctionWeb / Node.js 20） |

## 目录结构

```
health-record/
├── index.html             # 主页面（登录、记录、设置、各类弹层）
├── css/
│   └── style.css          # 薄荷绿风格样式
├── js/
│   ├── db.js              # 内置食物库 + 运动 MET 库
│   └── app.js             # 前端全部交互逻辑（localStorage 缓存 + 云同步）
├── server.js              # 后端：静态托管 + REST API + Supabase 访问
├── manifest.webmanifest   # PWA 清单
├── sw.js                  # Service Worker（网络优先，离线回退缓存）
├── icons/                 # 应用图标（180/192/512）
├── supabase-schema.sql    # Supabase 建表脚本
└── package.json           # 依赖清单（当前无运行时依赖）
```

## 快速开始（本地运行）

### 1. 准备 Supabase

1. 在 [supabase.com](https://supabase.com) 创建项目，记下 **Project URL** 和 **secret key**（`sb_secret_...`）
2. 打开项目的 **SQL Editor**，执行 [`supabase-schema.sql`](supabase-schema.sql) 中的建表脚本

### 2. 设置环境变量并启动

```powershell
$env:PORT = '8080'
$env:SUPABASE_URL = 'https://<你的项目>.supabase.co'
$env:SUPABASE_SERVICE_ROLE_KEY = 'sb_secret_...'
node server.js
```

然后浏览器打开 `http://localhost:8080`。

## 环境变量

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `SUPABASE_URL` | 是 | Supabase 项目 URL |
| `SUPABASE_SERVICE_ROLE_KEY` | 是 | Supabase secret key（仅后端使用，勿泄露） |
| `PORT` | 否 | 监听端口，默认 `8000` |

## REST API

所有接口返回 JSON。除注册/登录外，需在请求头携带 `Authorization: Bearer <token>`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/register` | 注册（body：`username`、`password`），返回 `token` |
| POST | `/api/login` | 登录，返回 `token` |
| POST | `/api/logout` | 退出登录 |
| GET | `/api/me` | 获取当前用户信息 |
| GET | `/api/data` | 拉取当前用户全部数据 |
| PUT | `/api/data` | 上传当前用户全部数据（body：`{ data: {...} }`） |

> 密码使用 `scrypt` 加盐哈希存储；用户数据按 `user_id` 隔离，表仅授权给 `service_role`，浏览器端无法直接访问。

## 计算公式

- **基础代谢 BMR（Mifflin-St Jeor）**
  - 男：`10 × 体重(kg) + 6.25 × 身高(cm) − 5 × 年龄 + 5`
  - 女：`10 × 体重(kg) + 6.25 × 身高(cm) − 5 × 年龄 − 161`

- **热量缺口**
  - `维持消耗 = 基础代谢 × 活动系数`
  - `总消耗 TDEE = 维持消耗 + 运动消耗`
  - `热量缺口 = 总消耗 − 饮食摄入`
  - 减脂期推荐每日缺口 300~500 千卡，不建议长期超过 1000 千卡

- **运动消耗**
  - `消耗(千卡) = MET × 体重(kg) × 时长(小时)`

- **谭成义营养素计算法（三个月减脂版）**
  - 每日目标克数 = 体重(kg) × 系数（按每周运动总时长选档）
  - 碳水 2.2~3.5、蛋白质 1.4~1.8、脂肪 0.8~1.1；女生碳水系数下调 0.3
  - 热量 = 碳水 × 4 + 蛋白质 × 4 + 脂肪 × 9（kcal/g）

## 部署

项目通过 Trae 部署平台以 FunctionWeb（Node.js 20）方式部署：

- 静态文件位于 `public/`
- 构建脚本 `build.sh`：安装依赖并拷贝 `server.js`、`public/` 到 `dist/`
- 启动脚本 `run.sh`：`node server.js`
- 运行时环境变量 `SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY` 由部署配置注入

## 数据说明

- 食物热量为「每 100 克」的近似值，数据来源为《中国食物成分表》常见值，仅供参考
- 未登录时以「本地模式」使用，数据仅存于当前浏览器 `localStorage`
- 登录后数据自动同步到 Supabase，多设备共享
