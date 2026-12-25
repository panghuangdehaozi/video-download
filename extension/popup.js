import { readBilibili, readDouyin, readYouTube, readTencent } from './sources.js'

const $ = selector => document.querySelector(selector)
const platforms = [
  { host: /(^|\.)douyin\.com$/, name: '抖音', read: readDouyin, world: 'MAIN' },
  { host: /(^|\.)bilibili\.com$/, name: '哔哩哔哩', read: readBilibili, world: 'ISOLATED' },
  { host: /^(www\.|m\.)?youtube\.com$/, name: 'YouTube', read: readYouTube, world: 'MAIN' },
  { host: /(^|\.)v\.qq\.com$/, name: '腾讯视频', read: readTencent, world: 'ISOLATED' }
]
const tasks = new Map()
let media, platform, tabId, port

function formatSize(bytes) {
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(2) + ' GB'
  if (bytes < 1024 ** 2) return Math.ceil(bytes / 1024) + ' KB'
  return (bytes / 1024 ** 2).toFixed(1) + ' MB'
}

function formatTime(seconds) {
  const parts = [Math.floor(seconds / 60) % 60, Math.floor(seconds) % 60]
  if (seconds >= 3600) parts.unshift(Math.floor(seconds / 3600))
  return parts.map(n => String(n).padStart(2, '0')).join(':')
}

function status(text, { sites = false, error = false } = {}) {
  $('#empty').hidden = sites && tasks.size > 0
  $('#media').hidden = true
  $('#status').textContent = text
  $('#status').classList.toggle('error', error)
  $('nav').hidden = !sites
  $('#refresh').disabled = !error && !sites
}

function busy(active) {
  $('#download').hidden = active
  $('#quality').disabled = active || media.choices.length === 1
  $('#refresh').disabled = active
}

function updateSize() {
  const choice = media.choices[$('#quality').selectedIndex]
  $('#size').textContent = choice.size ? (choice.estimated ? '约 ' : '') + formatSize(choice.size) : ''
}

function showMedia(result) {
  media = result
  $('#empty').hidden = true
  $('#media').hidden = false
  $('#platform').textContent = platform.name
  $('#title').textContent = media.title
  const preview = $('.preview')
  const cover = $('#cover')
  preview.classList.add('compact')
  if (/^https:\/\/[\w.-]+\.(hdslb\.com|biliimg\.com|douyinpic\.com|douyinstatic\.com|byteimg\.com|ytimg\.com|qpic\.cn|gtimg\.com)\//.test(media.cover)
      && !media.cover.endsWith('/transparent.png')) {
    cover.onload = () => {
      preview.style.setProperty('--cover', 'url(' + JSON.stringify(cover.src) + ')')
      preview.classList.remove('compact')
    }
    cover.src = media.cover
  }
  $('#duration').hidden = !Number.isFinite(media.duration) || media.duration <= 0
  if (!$('#duration').hidden) $('#duration').textContent = formatTime(media.duration)
  $('#quality').replaceChildren(...media.choices.map((item, i) => new Option(item.label, i)))
  $('#message').textContent = ''
  renderTasks()
  updateSize()
}

async function identify() {
  media = undefined
  $('#message').textContent = ''
  if (!platform) {
    status('当前页不支持视频下载', { sites: true })
    return
  }
  status('正在识别视频…')
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId },
      world: platform.world,
      func: platform.read
    })
    if (result.error) throw new Error(result.error)
    showMedia(result)
  } catch (error) {
    status(error.message, { error: true })
  }
}

function renderTasks() {
  let currentIndex = -1
  for (const [id, task] of tasks) {
    const selected = tabId === task.tabId && media?.title === task.title && task.stage !== 'failed'
      ? media.choices.findIndex(choice => choice.label === task.label) : -1
    let row = document.getElementById(id)
    if (!row) {
      row = $('#task').content.firstElementChild.cloneNode(true)
      row.id = id
      row.querySelector('h3').textContent = task.title
      $('#tasks').append(row)
    }
    if (selected >= 0) currentIndex = selected
    row.querySelector('h3').hidden = selected >= 0
    const progress = row.querySelector('progress')
    const text = row.querySelector('span')
    const cancel = row.querySelector('button')
    cancel.hidden = task.stage === 'saving'
    cancel.onclick = () => port.postMessage({ type: task.stage === 'failed' ? 'dismiss' : 'cancel', id })
    progress.removeAttribute('value')
    switch (task.stage) {
      case 'progress':
        if (task.total) {
          const percent = Math.floor(task.bytes * 100 / task.total)
          progress.value = percent
          text.textContent = '下载中 ' + percent + '%'
        } else {
          text.textContent = task.bytes ? '下载中 · ' + formatSize(task.bytes) : '下载中…'
        }
        break
      case 'merging':
        progress.value = 100
        text.textContent = '合并音视频…'
        break
      case 'saving':
        progress.value = 100
        text.textContent = '保存中…'
        break
      case 'retry':
        text.textContent = '正在切换下载线路…'
        break
      case 'failed':
        row.querySelector('.meter').classList.add('error')
        text.textContent = '下载失败 · ' + task.error
        cancel.setAttribute('aria-label', '关闭错误')
        break
    }
  }
  if (media) {
    busy(currentIndex >= 0)
    if (currentIndex >= 0) {
      $('#quality').selectedIndex = currentIndex
      updateSize()
    }
  } else if (!platform) {
    $('#empty').hidden = tasks.size > 0
  }
}

function onMessage(event) {
  if (event.type === 'ready') {
    identify()
    return
  }
  if (event.type === 'task') {
    tasks.set(event.task.id, event.task)
  } else {
    const id = event.type === 'done' ? event.task.id : event.id
    tasks.delete(id)
    document.getElementById(id).remove()
    if (event.type === 'done') $('#message').textContent = event.message
  }
  renderTasks()
}

async function connect() {
  status('正在识别视频…')
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    tabId = tab.id
    const host = tab.url && new URL(tab.url).hostname
    platform = platforms.find(site => site.host.test(host))

    const result = await chrome.runtime.sendMessage({ type: 'prepare' })
    if (result.error) throw new Error(result.error)
    port = chrome.runtime.connect({ name: 'downloads' })
    port.onMessage.addListener(onMessage)
    port.onDisconnect.addListener(() => {
      port = undefined
      tasks.clear()
      $('#tasks').replaceChildren()
      status(chrome.runtime.lastError?.message || '后台下载连接已断开', { error: true })
    })
  } catch (error) {
    status(error.message, { error: true })
  }
}

$('#refresh').onclick = () => port ? identify() : connect()
$('#quality').onchange = updateSize
$('#download').onclick = () => {
  $('#message').textContent = ''
  busy(true)
  port.postMessage({
    type: 'start', id: crypto.randomUUID(), tabId, title: media.title,
    duration: media.duration, choice: media.choices[$('#quality').selectedIndex]
  })
}
connect()
