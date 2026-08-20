const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const ffmpegPath = require('ffmpeg-static')
const ffprobePath = require('@ffprobe-installer/ffprobe').path

let mainWindow
let activeProcess = null
let cancelRequested = false
const probeCache = new Map()
const videoExtensions = ['mp4', 'avi', 'mov', 'mkv', 'flv', 'wmv', 'webm', 'm4v', 'mpeg', 'mpg']

function binaryPath(binary) {
  if (!app.isPackaged) return binary
  return binary.replace('app.asar', 'app.asar.unpacked')
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1040,
    minHeight: 680,
    backgroundColor: '#090d18',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#090d18', symbolColor: '#8992a8', height: 42 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  const devUrl = process.env.VITE_DEV_SERVER_URL
  if (devUrl) mainWindow.loadURL(devUrl)
  else mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
}

app.whenReady().then(() => {
  createWindow()
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow())
})
app.on('window-all-closed', () => process.platform !== 'darwin' && app.quit())

ipcMain.handle('dialog:videos', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择视频文件',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: '视频文件', extensions: videoExtensions }, { name: '所有文件', extensions: ['*'] }]
  })
  return result.canceled ? [] : result.filePaths
})

ipcMain.handle('dialog:output', async () => {
  const result = await dialog.showOpenDialog(mainWindow, { title: '选择输出目录', properties: ['openDirectory', 'createDirectory'] })
  return result.canceled ? null : result.filePaths[0]
})

function probeRaw(inputPath, countFrames = false) {
  return new Promise((resolve, reject) => {
    const args = ['-v', 'error']
    if (countFrames) args.push('-count_frames')
    args.push('-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate,avg_frame_rate,nb_frames,nb_read_frames:format=duration,size', '-of', 'json', inputPath)
    const child = spawn(binaryPath(ffprobePath), args, { windowsHide: true })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (data) => { stdout += data })
    child.stderr.on('data', (data) => { stderr += data })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(stderr || '无法读取视频信息'))
      try {
        const data = JSON.parse(stdout)
        const stream = data.streams?.[0] || {}
        const [a, b] = String(stream.r_frame_rate || '0/1').split('/').map(Number)
        resolve({
          duration: Number(data.format?.duration || stream.duration || 0),
          size: Number(data.format?.size || 0),
          width: Number(stream.width || 0),
          height: Number(stream.height || 0),
          fps: b ? a / b : 0,
          frames: Number(stream.nb_frames || stream.nb_read_frames || 0)
        })
      } catch { reject(new Error('视频元数据解析失败')) }
    })
  })
}

async function probe(inputPath) {
  if (probeCache.has(inputPath)) return probeCache.get(inputPath)
  let metadata = await probeRaw(inputPath)
  // Some MJPEG/AVI recorders write duration_ts=0 even though all frames are valid.
  // Count frames only for these malformed/unfinished containers; normal files stay fast.
  if (metadata.duration <= 0 && metadata.fps > 0) {
    const counted = await probeRaw(inputPath, true)
    metadata = { ...metadata, ...counted }
    if (metadata.duration <= 0 && metadata.frames > 0) metadata.duration = metadata.frames / metadata.fps
  }
  if (metadata.duration <= 0) throw new Error('视频没有可识别的时长或有效画面')
  probeCache.set(inputPath, metadata)
  return metadata
}

ipcMain.handle('video:inspect', async (_event, inputPath) => {
  if (!path.isAbsolute(inputPath)) throw new Error('无效的视频路径')
  return probe(inputPath)
})

ipcMain.handle('shell:open', async (_event, target) => {
  if (!target || !path.isAbsolute(target)) return '路径无效'
  return shell.openPath(target)
})

function safeBaseName(filePath) {
  return path.basename(filePath, path.extname(filePath)).replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim() || 'video'
}

async function availableOutput(root, base) {
  let candidate = path.join(root, base)
  let suffix = 2
  while (fs.existsSync(candidate) && (await fsp.readdir(candidate)).length) candidate = path.join(root, `${base}_${suffix++}`)
  await fsp.mkdir(candidate, { recursive: true })
  return candidate
}

function parseClock(value) {
  if (value === '' || value == null) return null
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : null
}

function runFfmpeg(args, expectedDuration, notify) {
  return new Promise((resolve, reject) => {
    const child = spawn(binaryPath(ffmpegPath), args, { windowsHide: true })
    activeProcess = child
    let progressBuffer = ''
    let errorText = ''
    child.stdout.on('data', (chunk) => {
      progressBuffer += chunk.toString()
      const lines = progressBuffer.split(/\r?\n/)
      progressBuffer = lines.pop() || ''
      for (const line of lines) {
        const [key, raw] = line.split('=')
        if (key === 'out_time_us' || key === 'out_time_ms') {
          const seconds = Number(raw) / 1_000_000
          notify(Math.min(99, Math.max(0, (seconds / Math.max(expectedDuration, 0.01)) * 100)))
        }
      }
    })
    child.stderr.on('data', (data) => { errorText = (errorText + data.toString()).slice(-12000) })
    child.on('error', reject)
    child.on('close', (code) => {
      activeProcess = null
      if (cancelRequested) return reject(Object.assign(new Error('任务已取消'), { canceled: true }))
      if (code === 0) resolve()
      else reject(new Error(errorText.trim().split(/\r?\n/).slice(-5).join('\n') || `FFmpeg 退出码 ${code}`))
    })
  })
}

async function renameFrames(outputDir, options, fps) {
  const ext = options.format === 'png' ? 'png' : 'jpg'
  const files = (await fsp.readdir(outputDir)).filter((name) => new RegExp(`^frame_\\d+\\.${ext}$`, 'i').test(name)).sort()
  const start = parseClock(options.start) || 0
  const step = options.strategy === 'frames'
    ? Number(options.frameStep) / Math.max(fps, 0.001)
    : options.strategy === 'speed'
      ? 18 / Math.max(0.01, Number(options.speed) || 60)
      : Number(options.interval)
  for (let index = 0; index < files.length; index++) {
    const timestamp = (start + index * step).toFixed(2).padStart(9, '0')
    const next = `frame_${timestamp}_${String(index + 1).padStart(6, '0')}.${ext}`
    await fsp.rename(path.join(outputDir, files[index]), path.join(outputDir, next))
  }
  return files.length
}

async function extractOne(inputPath, outputRoot, options, index, total) {
  const metadata = await probe(inputPath)
  const start = parseClock(options.start) || 0
  const requestedEnd = parseClock(options.end)
  const end = requestedEnd == null || requestedEnd === 0 ? metadata.duration : Math.min(requestedEnd, metadata.duration)
  if (start >= end) throw new Error('开始时间必须早于结束时间')
  const outputDir = await availableOutput(outputRoot, safeBaseName(inputPath))
  const ext = options.format === 'png' ? 'png' : 'jpg'
  const filters = []
  if (options.strategy === 'frames') filters.push(`select=not(mod(n\\,${Math.max(1, Number(options.frameStep) || 1)}))`)
  else {
    const interval = options.strategy === 'speed'
      ? 18 / Math.max(0.01, Number(options.speed) || 60)
      : Math.max(0.01, Number(options.interval) || 1)
    filters.push(`fps=1/${interval}`)
  }
  const width = Math.max(0, Number(options.width) || 0)
  const height = Math.max(0, Number(options.height) || 0)
  if (width || height) filters.push(`scale=${width || -2}:${height || -2}:flags=lanczos`)
  const args = ['-hide_banner', '-y', '-ss', String(start), '-i', inputPath, '-t', String(end - start), '-vf', filters.join(','), '-fps_mode', 'vfr']
  if (ext === 'jpg') args.push('-q:v', String(Math.max(2, Math.round(31 - (Math.max(1, Math.min(100, Number(options.quality) || 90)) / 100) * 29))))
  else args.push('-compression_level', '3')
  args.push('-progress', 'pipe:1', '-nostats', path.join(outputDir, `frame_%08d.${ext}`))

  const startedAt = Date.now()
  await runFfmpeg(args, end - start, (percent) => mainWindow?.webContents.send('extract:progress', { type: 'progress', index, total, percent, inputPath, outputDir }))
  const count = await renameFrames(outputDir, options, metadata.fps)
  const elapsed = (Date.now() - startedAt) / 1000
  const log = [
    'FrameFlow 视频抽帧日志', `生成时间: ${new Date().toLocaleString('zh-CN')}`, `输入文件: ${inputPath}`,
    `输出目录: ${outputDir}`, `视频信息: ${metadata.width}x${metadata.height}, ${metadata.fps.toFixed(3)} FPS, ${metadata.duration.toFixed(3)} 秒`,
    `提取范围: ${start.toFixed(3)} - ${end.toFixed(3)} 秒`,
    `提取策略: ${options.strategy === 'frames'
      ? `每 ${options.frameStep} 帧`
      : options.strategy === 'speed'
        ? `按行驶速度 ${options.speed} km/h，每 5 米一张（间隔 ${(18 / Math.max(0.01, Number(options.speed) || 60)).toFixed(3)} 秒）`
        : `每 ${options.interval} 秒`}`,
    `输出设置: ${ext.toUpperCase()}, 质量 ${options.quality}, 尺寸 ${width || '自动'}x${height || '自动'}`,
    `提取数量: ${count} 张`, `处理耗时: ${elapsed.toFixed(2)} 秒`
  ].join('\r\n')
  await fsp.writeFile(path.join(outputDir, 'extraction_log.txt'), log, 'utf8')
  return { inputPath, outputDir, count, elapsed }
}

ipcMain.handle('extract:start', async (_event, payload) => {
  if (activeProcess) throw new Error('已有任务正在执行')
  const files = Array.isArray(payload?.files) ? payload.files.filter(path.isAbsolute) : []
  const outputRoot = payload?.outputRoot
  if (!files.length || !outputRoot || !path.isAbsolute(outputRoot)) throw new Error('请选择视频和输出目录')
  await fsp.mkdir(outputRoot, { recursive: true })
  cancelRequested = false
  const results = []
  for (let index = 0; index < files.length; index++) {
    if (cancelRequested) break
    mainWindow?.webContents.send('extract:progress', { type: 'started', index, total: files.length, inputPath: files[index] })
    try {
      const result = await extractOne(files[index], outputRoot, payload.options || {}, index, files.length)
      results.push(result)
      mainWindow?.webContents.send('extract:progress', { type: 'completed', index, total: files.length, ...result })
    } catch (error) {
      if (error.canceled) break
      results.push({ inputPath: files[index], error: error.message })
      mainWindow?.webContents.send('extract:progress', { type: 'error', index, total: files.length, inputPath: files[index], message: error.message })
    }
  }
  return { canceled: cancelRequested, results }
})

ipcMain.handle('extract:cancel', () => {
  cancelRequested = true
  if (activeProcess && !activeProcess.killed) activeProcess.kill()
  return true
})
