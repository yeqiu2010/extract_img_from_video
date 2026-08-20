# FrameFlow 视频抽帧

面向 Windows 的本地视频批量抽帧工具。使用 Electron + Vue 构建界面，FFmpeg 负责视频解码和图片编码；安装包内置运行组件，用户无需另外安装 Python 或 FFmpeg。

## 功能

- 支持 MP4、AVI、MOV、MKV、FLV、WMV、WebM、M4V、MPEG 等格式
- 按时间间隔、帧步长或行驶速度提取，支持自定义起止时间
- 行驶速度模式按每 5 米一张换算间隔，例如 60 km/h 对应 0.3 秒一张
- JPG 质量控制、无损 PNG、Lanczos 高质量尺寸缩放
- 多视频队列、逐项进度、总进度、任务取消和错误隔离
- 输出到以视频名命名的文件夹，已有目录自动添加数字后缀
- 图片按时间戳与顺序编号，自动生成 `extraction_log.txt`
- 全部数据在本机处理

## 开发运行

环境要求：Node.js 20 或更高版本。

```powershell
npm install
npm run dev
```

## 构建 Windows 安装包

```powershell
npm install
npm run build
```

安装程序输出到 `release` 目录。首次安装依赖时需要联网下载 Electron 与 FFmpeg 二进制文件。

## 构建 Windows 免安装版

```powershell
npm install
npm run build:portable
```

生成的 `FrameFlow 视频抽帧 Portable 版本号.exe` 是单文件免安装版本，复制到任意目录后双击即可运行。运行时只会在 Windows 临时目录中解压应用资源，不会创建安装目录或桌面快捷方式。

## 输出结构

```text
选择的输出目录/
└─ 视频文件名/
   ├─ frame_000000.00_000001.jpg
   ├─ frame_000001.00_000002.jpg
   └─ extraction_log.txt
```

如果同名目录中已有内容，会创建 `视频文件名_2`、`视频文件名_3`，避免覆盖已有结果。

## 说明

项目能力参考了 [skill-video-frame-extractor](https://github.com/xiexikang/skill-video-frame-extractor)，桌面版本使用 FFmpeg 替代 Python/OpenCV 后端，以提升 Windows 安装包的格式兼容性与免配置体验。
