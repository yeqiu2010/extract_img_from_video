<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'

const api = window.frameFlow
const files = ref([])
const outputRoot = ref('')
const running = ref(false)
const dragActive = ref(false)
const currentIndex = ref(-1)
const currentPercent = ref(0)
const statusText = ref('等待开始')
const results = ref([])
const toast = ref('')
const errorDialog = ref(null)
let toastTimer
let unsubscribe

const options = reactive({
  strategy: 'interval', interval: 1, frameStep: 30, speed: 60,
  start: 0, end: '', format: 'jpg', quality: 92,
  width: '', height: ''
})

const supported = /\.(mp4|avi|mov|mkv|flv|wmv|webm|m4v|mpeg|mpg)$/i
const totalDuration = computed(() => files.value.reduce((sum, file) => sum + (file.meta?.duration || 0), 0))
const estimatedCount = computed(() => files.value.reduce((sum, file) => {
  if (!file.meta) return sum
  const start = Number(options.start) || 0
  const end = Number(options.end) > 0 ? Math.min(Number(options.end), file.meta.duration) : file.meta.duration
  const span = Math.max(0, end - start)
  if (options.strategy === 'frames') return sum + Math.ceil(span * file.meta.fps / Math.max(1, Number(options.frameStep) || 1))
  const interval = options.strategy === 'speed'
    ? 18 / Math.max(0.01, Number(options.speed) || 60)
    : Math.max(0.01, Number(options.interval) || 1)
  return sum + Math.ceil(span / interval)
}, 0))
const speedInterval = computed(() => 18 / Math.max(0.01, Number(options.speed) || 60))
const overallPercent = computed(() => {
  if (!files.value.length || currentIndex.value < 0) return 0
  return Math.min(100, ((currentIndex.value + currentPercent.value / 100) / files.value.length) * 100)
})
const canStart = computed(() => files.value.some((file) => file.state !== 'invalid') && outputRoot.value && !running.value)

function notify(message) {
  toast.value = message
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toast.value = '' }, 2800)
}

function filename(filePath) { return filePath.split(/[\\/]/).pop() || filePath }
function formatDuration(seconds = 0) {
  const whole = Math.round(seconds)
  const h = Math.floor(whole / 3600)
  const m = Math.floor((whole % 3600) / 60)
  const s = whole % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`
}
function formatBytes(bytes = 0) {
  if (!bytes) return '—'
  const units = ['B', 'KB', 'MB', 'GB']
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), 3)
  return `${(bytes / 1024 ** index).toFixed(index > 1 ? 1 : 0)} ${units[index]}`
}

async function addPaths(paths) {
  const existing = new Set(files.value.map((item) => item.path.toLowerCase()))
  const valid = paths.filter((path) => supported.test(path) && !existing.has(path.toLowerCase()))
  if (!valid.length) return paths.length && notify('没有可添加的视频，或文件已在队列中')
  const additions = valid.map((path) => ({ path, name: filename(path), meta: null, state: 'pending', progress: 0 }))
  files.value.push(...additions)
  await Promise.all(additions.map(async (file) => {
    try { file.meta = await api.inspectVideo(file.path) }
    catch (error) { file.state = 'invalid'; file.error = error.message }
  }))
}

async function chooseVideos() { await addPaths(await api.chooseVideos()) }
async function chooseOutput() {
  const selected = await api.chooseOutput()
  if (selected) outputRoot.value = selected
}
async function handleDrop(event) {
  dragActive.value = false
  const paths = [...event.dataTransfer.files].map((file) => api.pathForFile(file)).filter(Boolean)
  await addPaths(paths)
}
function removeFile(index) { if (!running.value) files.value.splice(index, 1) }
function showError(file) {
  errorDialog.value = { name: file.name, message: file.error || '未知错误' }
}

async function startExtraction() {
  if (!canStart.value) return
  const start = Number(options.start) || 0
  const end = options.end === '' ? '' : Number(options.end)
  if (end !== '' && end > 0 && end <= start) return notify('结束时间必须晚于开始时间')
  if (options.strategy === 'interval' && Number(options.interval) <= 0) return notify('时间间隔必须大于 0')
  if (options.strategy === 'frames' && Number(options.frameStep) < 1) return notify('帧步长至少为 1')
  if (options.strategy === 'speed' && Number(options.speed) <= 0) return notify('行驶速度必须大于 0')
  running.value = true
  currentIndex.value = 0
  currentPercent.value = 0
  results.value = []
  files.value.forEach((file) => { file.state = file.state === 'invalid' ? 'invalid' : 'pending'; file.progress = 0 })
  statusText.value = '正在准备…'
  try {
    const response = await api.start({
      files: files.value.filter((file) => file.state !== 'invalid').map((file) => file.path),
      outputRoot: outputRoot.value,
      options: { ...options }
    })
    results.value = response.results
    statusText.value = response.canceled ? '已取消' : `处理完成 · ${response.results.filter((item) => !item.error).length} 个视频`
    if (!response.canceled) currentPercent.value = 100
  } catch (error) {
    statusText.value = '处理失败'
    notify(error.message || '任务执行失败')
  } finally { running.value = false }
}

async function cancelExtraction() {
  statusText.value = '正在取消…'
  await api.cancel()
}

function handleProgress(event) {
  currentIndex.value = event.index
  const item = files.value.find((file) => file.path === event.inputPath)
  if (!item) return
  if (event.type === 'started') {
    item.state = 'running'; item.progress = 0; currentPercent.value = 0
    statusText.value = `正在处理 ${event.index + 1}/${event.total} · ${item.name}`
  } else if (event.type === 'progress') {
    currentPercent.value = event.percent; item.progress = event.percent
  } else if (event.type === 'completed') {
    item.state = 'done'; item.progress = 100; item.outputDir = event.outputDir; item.count = event.count
    currentPercent.value = 100
  } else if (event.type === 'error') {
    item.state = 'error'; item.error = event.message; currentPercent.value = 100
  }
}

onMounted(() => { unsubscribe = api.onProgress(handleProgress) })
onBeforeUnmount(() => { unsubscribe?.(); clearTimeout(toastTimer) })
</script>

<template>
  <div class="app-shell">
    <header class="titlebar">
      <div class="brand-mark"><span></span><span></span><span></span></div>
      <div class="brand">FrameFlow <em>视频抽帧</em></div>
      <div class="title-hint">本地处理 · 隐私安全</div>
    </header>

    <main class="workspace">
      <section class="hero">
        <div>
          <p class="eyebrow">VIDEO TO FRAME · WINDOWS</p>
          <h1>巡检视频抽帧</h1>
          <p class="subtitle">批量提取视频帧，精确控制时间与质量。所有处理均在本机完成。</p>
        </div>
        <div class="hero-stats">
          <div><strong>{{ files.length }}</strong><span>队列视频</span></div>
          <div><strong>{{ formatDuration(totalDuration) }}</strong><span>总时长</span></div>
          <div><strong>≈ {{ estimatedCount }}</strong><span>预计图片</span></div>
        </div>
      </section>

      <div class="content-grid">
        <section class="main-column">
          <div class="panel queue-panel">
            <div class="panel-head">
              <div><span class="step">01</span><h2>视频队列</h2><span class="count">{{ files.length }}</span></div>
              <button class="text-button" :disabled="running || !files.length" @click="files = []">清空队列</button>
            </div>

            <button class="dropzone" :class="{ active: dragActive }" :disabled="running"
              @click="chooseVideos" @dragover.prevent="dragActive = true" @dragleave.prevent="dragActive = false" @drop.prevent="handleDrop">
              <span class="upload-icon">
                <svg viewBox="0 0 24 24"><path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3"/></svg>
              </span>
              <span><b>拖放视频到这里</b><small>或点击选择文件 · 支持 MP4、AVI、MOV、MKV、FLV、WMV、WebM</small></span>
              <span class="add-button">选择视频</span>
            </button>

            <div v-if="files.length" class="file-list">
              <div v-for="(file, index) in files" :key="file.path" class="file-row">
                <div class="file-thumb">
                  <svg viewBox="0 0 24 24"><path d="M5 4h14v16H5zM9 4v3M9 17v3M15 4v3M15 17v3M5 9h4M15 9h4M5 15h4M15 15h4"/></svg>
                </div>
                <div class="file-info">
                  <strong :title="file.path">{{ file.name }}</strong>
                  <span v-if="file.meta">{{ formatDuration(file.meta.duration) }} · {{ file.meta.width }}×{{ file.meta.height }} · {{ file.meta.fps.toFixed(2) }} FPS · {{ formatBytes(file.meta.size) }}</span>
                  <span v-else-if="file.error" class="error-text">{{ file.error }}</span>
                  <span v-else>正在读取视频信息…</span>
                  <i v-if="file.state === 'running'" :style="{ width: `${file.progress}%` }"></i>
                </div>
                <button v-if="file.state === 'error' || file.state === 'invalid'" class="file-status error" title="查看异常详情" @click="showError(file)">查看异常</button>
                <span v-else class="file-status" :class="file.state">
                  {{ file.state === 'done' ? `${file.count} 张` : file.state === 'running' ? `${Math.round(file.progress)}%` : file.state === 'error' || file.state === 'invalid' ? '异常' : '待处理' }}
                </span>
                <button v-if="file.outputDir" class="icon-button" title="打开输出目录" @click="api.openPath(file.outputDir)">↗</button>
                <button v-else class="icon-button remove" :disabled="running" title="移除" @click="removeFile(index)">×</button>
              </div>
            </div>
          </div>

          <div class="panel output-panel">
            <div class="panel-head"><div><span class="step">02</span><h2>保存位置</h2></div></div>
            <div class="path-picker">
              <svg viewBox="0 0 24 24"><path d="M3 6h7l2 2h9v10H3z"/></svg>
              <span :class="{ placeholder: !outputRoot }">{{ outputRoot || '请选择图片输出目录' }}</span>
              <button @click="chooseOutput" :disabled="running">浏览</button>
            </div>
            <p class="tip">每个视频会自动创建同名文件夹；若目录已存在，将添加数字后缀以保护已有图片。</p>
          </div>
        </section>

        <aside class="panel settings-panel">
          <div class="panel-head"><div><span class="step">03</span><h2>提取设置</h2></div></div>

          <label class="field-title">提取方式</label>
          <div class="segmented">
            <button :class="{ selected: options.strategy === 'interval' }" :disabled="running" @click="options.strategy = 'interval'">按时间间隔</button>
            <button :class="{ selected: options.strategy === 'frames' }" :disabled="running" @click="options.strategy = 'frames'">按帧步长</button>
            <button :class="{ selected: options.strategy === 'speed' }" :disabled="running" @click="options.strategy = 'speed'">按行驶速度</button>
          </div>
          <label class="input-label">
            <span>{{ options.strategy === 'interval' ? '每隔多少秒' : options.strategy === 'frames' ? '每隔多少帧' : '车辆行驶速度' }}</span>
            <div>
              <input v-if="options.strategy === 'interval'" v-model.number="options.interval" type="number" min="0.01" step="0.1" :disabled="running">
              <input v-else-if="options.strategy === 'frames'" v-model.number="options.frameStep" type="number" min="1" step="1" :disabled="running">
              <input v-else v-model.number="options.speed" type="number" min="0.1" step="1" :disabled="running">
              <em>{{ options.strategy === 'interval' ? '秒' : options.strategy === 'frames' ? '帧' : 'km/h' }}</em>
            </div>
          </label>
          <div v-if="options.strategy === 'speed'" class="speed-calculation">
            <span>每 5 米提取 1 张</span><b>间隔 {{ speedInterval.toFixed(3) }} 秒</b>
          </div>

          <div class="divider"></div>
          <label class="field-title">时间范围 <small>留空结束时间表示视频末尾</small></label>
          <div class="two-inputs">
            <label><span>开始（秒）</span><input v-model.number="options.start" type="number" min="0" step="0.1" :disabled="running"></label>
            <label><span>结束（秒）</span><input v-model="options.end" type="number" min="0" step="0.1" placeholder="视频末尾" :disabled="running"></label>
          </div>

          <div class="divider"></div>
          <label class="field-title">图片设置</label>
          <div class="format-row">
            <div class="mini-segment"><button :class="{ selected: options.format === 'jpg' }" :disabled="running" @click="options.format = 'jpg'">JPG</button><button :class="{ selected: options.format === 'png' }" :disabled="running" @click="options.format = 'png'">PNG</button></div>
            <span class="quality-value">质量 {{ options.format === 'png' ? '无损' : options.quality }}</span>
          </div>
          <input v-model.number="options.quality" class="range" type="range" min="50" max="100" :disabled="running || options.format === 'png'">

          <label class="field-title size-title">输出尺寸 <small>留空保持比例与原始尺寸</small></label>
          <div class="two-inputs size-inputs">
            <label><span>宽度</span><input v-model="options.width" type="number" min="16" placeholder="自动" :disabled="running"></label>
            <b>×</b>
            <label><span>高度</span><input v-model="options.height" type="number" min="16" placeholder="自动" :disabled="running"></label>
          </div>

          <div class="settings-footer">
            <div v-if="running" class="progress-info">
              <div><span>{{ statusText }}</span><b>{{ Math.round(overallPercent) }}%</b></div>
              <i><em :style="{ width: `${overallPercent}%` }"></em></i>
            </div>
            <div v-else-if="statusText !== '等待开始'" class="finished-message">{{ statusText }}</div>
            <button v-if="!running" class="primary-button" :disabled="!canStart" @click="startExtraction">
              <svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>开始提取
            </button>
            <button v-else class="cancel-button" @click="cancelExtraction">停止任务</button>
          </div>
        </aside>
      </div>
      <footer class="copyright">软件版权归属：天津华北地质勘查局核工业二四七大队 &amp; 武汉市测绘研究院</footer>
    </main>

    <div v-if="errorDialog" class="modal-backdrop" @click.self="errorDialog = null">
      <section class="error-dialog" role="dialog" aria-modal="true" aria-label="异常详情">
        <div class="dialog-icon">!</div>
        <div class="dialog-copy">
          <h3>视频处理异常</h3>
          <p class="dialog-file">{{ errorDialog.name }}</p>
          <pre>{{ errorDialog.message }}</pre>
          <p class="dialog-tip">请确认视频未被其他程序占用、文件未损坏，且输出目录有足够空间和写入权限。</p>
        </div>
        <button class="dialog-close" @click="errorDialog = null">知道了</button>
      </section>
    </div>
    <transition name="toast"><div v-if="toast" class="toast-message">{{ toast }}</div></transition>
  </div>
</template>
