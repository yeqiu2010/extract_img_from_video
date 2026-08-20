const { contextBridge, ipcRenderer, webUtils } = require('electron')

contextBridge.exposeInMainWorld('frameFlow', {
  chooseVideos: () => ipcRenderer.invoke('dialog:videos'),
  pathForFile: (file) => webUtils.getPathForFile(file),
  chooseOutput: () => ipcRenderer.invoke('dialog:output'),
  inspectVideo: (path) => ipcRenderer.invoke('video:inspect', path),
  start: (payload) => ipcRenderer.invoke('extract:start', payload),
  cancel: () => ipcRenderer.invoke('extract:cancel'),
  openPath: (path) => ipcRenderer.invoke('shell:open', path),
  onProgress: (callback) => {
    const listener = (_event, value) => callback(value)
    ipcRenderer.on('extract:progress', listener)
    return () => ipcRenderer.removeListener('extract:progress', listener)
  }
})
