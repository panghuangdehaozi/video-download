import { defaultQuality, downloadJob, identifyVideo, siteFor } from './sites.js'

const $ = selector => document.querySelector(selector)
const tasks = new Map()
let media, site, tab, port, messageTimer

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

function notice(text, error = false) {
  clearTimeout(messageTimer)
  $('#message').textContent = text
  $('#message').classList.toggle('error', error)
  if (text && !error) messageTimer = setTimeout(() => notice(''), 3000)
}

function status(text, { sites = false, error = false } = {}) {
  $('#empty').hidden = sites && tasks.size > 0
  $('#media').hidden = true
  $('#status').textContent = text
  $('#status').classList.toggle('error', error)
  $('nav').hidden = !sites
  $('#refresh').disabled = !error && !sites
}

function updateQueue() {
  const count = $('#tasks').childElementCount
  $('#queue').hidden = !count
  $('#count').textContent = count
  if (!$('nav').hidden) $('#empty').hidden = tasks.size > 0
}

function selection() {
  const choice = media.choices[$('#quality').selectedIndex]
  const active = [...tasks.values()].find(task => task.site === site.name &&
    task.videoId === media.videoId && task.label === choice.label && task.stage !== 'failed')
  // 当前任务直接替换下载按钮，切换画质后回到下方列表。
  const current = $('#current article')
  if (current && current.id !== active?.id) $('#tasks').prepend(current)
  if (active && active.id !== current?.id) $('#current').append(document.getElementById(active.id))
  $('#download').disabled = false
  $('#download').hidden = !!active
  $('#size').textContent = choice.size ? (choice.estimated ? '约 ' : '') + formatSize(choice.size) : ''
  updateQueue()
}

function showMedia(result, index) {
  media = result
  $('#empty').hidden = true
  $('#media').hidden = false
  $('#refresh').disabled = false
  $('#platform').textContent = site.name
  $('#title').textContent = media.title
  const preview = $('.preview')
  const cover = $('#cover')
  preview.classList.add('compact')
  cover.removeAttribute('src')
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
  $('#quality').selectedIndex = index
  $('#quality').disabled = media.choices.length === 1
  selection()
}

async function identify() {
  media = undefined
  $('#tasks').prepend(...$('#current').children)
  updateQueue()
  notice('')
  status('正在识别视频…')
  try {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true })
    tab = active
    site = siteFor(tab.url)
    if (!site) {
      status('当前页不支持视频下载', { sites: true })
      return
    }
    const result = await identifyVideo(tab.id, site)
    showMedia(result, await defaultQuality(site, result.choices))
  } catch (error) {
    status(error.message, { error: true })
  }
}

const stages = {
  queued: '排队中', paused: '已暂停', progress: '下载中', retry: '正在重试',
  merging: '合并音视频', saving: '保存中', failed: '下载失败'
}
const controls = {
  queued: 'pause', progress: 'pause', retry: 'pause', paused: 'resume', failed: 'retry'
}
const labels = { pause: '暂停下载', resume: '继续下载', retry: '重试下载', dismiss: '关闭错误', cancel: '取消下载' }

function renderTask(task) {
  const { id, stage, title, site, label, bytes, total, speed } = task
  let row = document.getElementById(id)
  if (!row) {
    row = $('#task').content.firstElementChild.cloneNode(true)
    row.id = id
    row.querySelector('h3').textContent = title
    row.querySelector('.details').textContent = site + ' · ' + label + ' · '
    $('#tasks').append(row)
  }
  row.dataset.stage = stage
  const percent = total ? Math.min(100, Math.floor(bytes * 100 / total)) : 0
  const ratio = total && ['paused', 'progress'].includes(stage) ? ' ' + percent + '%' : ''
  row.querySelector('.stage').textContent = stages[stage] + ratio
  const progress = row.querySelector('progress')
  progress.hidden = stage === 'failed'
  if (total) progress.value = percent
  else progress.removeAttribute('value')

  const [size, estimate] = row.querySelectorAll('.stats span')
  size.textContent = stage === 'failed' ? task.error : formatSize(bytes) + (total ? ' / ' + formatSize(total) : '')
  const remaining = total > bytes && speed ? ' · 剩余 ' + formatTime(Math.ceil((total - bytes) / speed)) : ''
  estimate.textContent = speed ? formatSize(speed) + '/s' + remaining : ''

  const control = controls[stage]
  const button = row.querySelector('.control')
  button.hidden = !control
  if (control) {
    button.querySelector('use').setAttribute('href', '#' + control)
    button.setAttribute('aria-label', labels[control])
    button.onclick = () => port.postMessage({ type: control, id })
  }
  const cancel = row.querySelector('.cancel')
  const type = stage === 'failed' ? 'dismiss' : 'cancel'
  cancel.hidden = stage === 'saving'
  cancel.setAttribute('aria-label', labels[type])
  cancel.onclick = () => port.postMessage({ type, id })
}

function onMessage(event) {
  if (event.type === 'ready') {
    identify()
    return
  }
  if (event.type === 'notice') {
    notice(event.message, true)
    return
  }
  if (event.type === 'task') {
    tasks.set(event.task.id, event.task)
    renderTask(event.task)
  } else if (event.type === 'done') {
    tasks.delete(event.task.id)
    document.getElementById(event.task.id).remove()
    notice(event.message)
  }
  if (media) selection()
  else updateQueue()
}

async function connect() {
  status('正在识别视频…')
  try {
    const result = await chrome.runtime.sendMessage({ type: 'prepare' })
    if (result.error) throw new Error(result.error)
    port = chrome.runtime.connect({ name: 'downloads' })
    port.onMessage.addListener(onMessage)
    port.onDisconnect.addListener(() => {
      port = undefined
      tasks.clear()
      $('#current').replaceChildren()
      $('#tasks').replaceChildren()
      $('#queue').hidden = true
      status(chrome.runtime.lastError?.message || '后台下载连接已断开', { error: true })
    })
  } catch (error) {
    status(error.message, { error: true })
  }
}

const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
})

function renderHistory(history) {
  $('#no-history').hidden = history.length > 0
  $('#clear').hidden = !history.length
  $('#clear').textContent = '清空'
  $('#records').replaceChildren(...history.map(entry => {
    const row = $('#record').content.firstElementChild.cloneNode(true)
    row.querySelector('h3').textContent = entry.title
    row.querySelector('p').textContent = [
      entry.site, entry.label, formatSize(entry.size), dateFormat.format(entry.at)
    ].join(' · ')
    row.querySelector('button').onclick = async () => {
      const [file] = await chrome.downloads.search({ id: entry.id })
      if (!file?.exists) {
        notice('文件或浏览器下载记录已移除', true)
        return
      }
      chrome.downloads.show(entry.id)
    }
    return row
  }))
}

async function showView(view) {
  notice('')
  for (const panel of ['home', 'history', 'settings']) $('#' + panel).hidden = view !== panel
  if (view === 'history') {
    const { history } = await chrome.storage.local.get({ history: [] })
    renderHistory(history)
  }
  if (view === 'settings') {
    const prefs = await chrome.storage.local.get({ remember: true, floating: true, notifications: true, historyEnabled: true })
    for (const [id, enabled] of Object.entries(prefs)) $('#' + id).checked = enabled
  }
}

for (const button of document.querySelectorAll('[data-view]')) {
  button.onclick = () => showView(button.dataset.view)
}
$('#settings').onchange = event => {
  const { id, checked } = event.target
  chrome.storage.local.set({ [id]: checked })
}
$('#clear').onclick = async () => {
  if ($('#clear').textContent === '清空') {
    $('#clear').textContent = '确认清空'
    return
  }
  await navigator.locks.request('history', () => chrome.storage.local.set({ history: [] }))
}
chrome.storage.local.onChanged.addListener(changes => {
  if (changes.history && !$('#history').hidden) renderHistory(changes.history.newValue)
})
$('#refresh').onclick = () => port ? identify() : connect()
$('#quality').onchange = async () => {
  selection()
  const label = media.choices[$('#quality').selectedIndex].label
  const { remember } = await chrome.storage.local.get({ remember: true })
  if (remember) await chrome.storage.local.set({ ['quality.' + site.name]: label })
}
$('#download').onclick = () => {
  notice('')
  $('#download').disabled = true
  port.postMessage({ type: 'start', ...downloadJob(tab, site, media, $('#quality').selectedIndex) })
}
window.addEventListener('unhandledrejection', event => notice(event.reason.message, true))
connect()
