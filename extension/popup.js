import { readBilibili, readDouyin } from './sources.js'

const $ = selector => document.querySelector(selector)
let media, platform, target, port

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
  $('#empty').hidden = false
  $('#media').hidden = true
  $('#status').textContent = text
  $('#status').classList.toggle('error', error)
  $('nav').hidden = !sites
  $('#refresh').disabled = !error && !sites
}

function busy(active) {
  $('#download').hidden = active
  $('#transfer').hidden = !active
  $('#quality').disabled = active || media.choices.length === 1
  $('#refresh').disabled = active
}

function updateSize() {
  const choice = media.choices[$('#quality').selectedIndex]
  $('#size').textContent = choice.size ? (choice.estimated ? '约 ' : '') + formatSize(choice.size) : ''
}

function showMedia(result, index = 0) {
  media = result
  $('#empty').hidden = true
  $('#media').hidden = false
  $('#platform').textContent = platform
  $('#title').textContent = media.title
  const preview = $('.preview')
  const cover = $('#cover')
  preview.classList.add('compact')
  if (/^https:\/\/[\w.-]+\.(hdslb\.com|biliimg\.com|douyinpic\.com|douyinstatic\.com|byteimg\.com)\//.test(media.cover)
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
  $('#message').textContent = ''
  busy(false)
  updateSize()
}

async function identify() {
  status('正在识别视频…')
  try {
    const douyin = platform === '抖音'
    const [{ result }] = await chrome.scripting.executeScript({
      target,
      world: douyin ? 'MAIN' : 'ISOLATED',
      func: douyin ? readDouyin : readBilibili
    })
    if (result.error) throw new Error(result.error)
    showMedia(result)
  } catch (error) {
    status(error.message, { error: true })
  }
}

function onMessage(event) {
  switch (event.type) {
    case 'ready':
      identify()
      break
    case 'running':
      showMedia(event.media, event.index)
      busy(true)
      break
    case 'progress': {
      if (event.total) {
        const percent = Math.floor(event.bytes * 100 / event.total)
        $('progress').value = percent
        $('#progressText').textContent = '下载中 ' + percent + '%'
      } else {
        $('progress').removeAttribute('value')
        $('#progressText').textContent = event.bytes ? '下载中 · ' + formatSize(event.bytes) : '下载中…'
      }
      break
    }
    case 'merging':
      $('progress').value = 100
      $('#progressText').textContent = '合并音视频…'
      break
    case 'retry':
      $('#progressText').textContent = '正在切换下载线路…'
      break
    case 'failed':
      if (!media) {
        status(event.message, { error: true })
        break
      }
      busy(false)
      $('#message').classList.add('error')
      $('#message').textContent = '下载失败 · ' + event.message
      break
    case 'saved':
    case 'cancelled':
      busy(false)
      $('#message').textContent = event.type === 'saved' ? '已提交到浏览器下载' : '已取消下载'
      break
  }
}

async function connect() {
  status('正在识别视频…')
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    const host = tab.url && new URL(tab.url).hostname
    if (/(^|\.)douyin\.com$/.test(host)) platform = '抖音'
    else if (/(^|\.)bilibili\.com$/.test(host)) platform = '哔哩哔哩'
    else {
      status('当前页不支持视频下载', { sites: true })
      return
    }
    const [{ documentId }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id }, files: ['mp4.js', 'download.js']
    })
    target = { tabId: tab.id, documentIds: [documentId] }
    port = chrome.tabs.connect(tab.id, { documentId })
    port.onMessage.addListener(onMessage)
    port.onDisconnect.addListener(() => {
      port = undefined
      status(chrome.runtime.lastError?.message || '视频页已关闭或刷新', { error: true })
    })
  } catch (error) {
    status(error.message, { error: true })
  }
}

$('#refresh').onclick = () => port ? identify() : connect()
$('#quality').onchange = updateSize
$('#download').onclick = () => {
  $('#message').textContent = ''
  $('#message').classList.remove('error')
  $('#progressText').textContent = '准备下载…'
  $('progress').removeAttribute('value')
  busy(true)
  port.postMessage({ type: 'start', media, index: $('#quality').selectedIndex })
}
$('#cancel').onclick = () => port.postMessage({ type: 'cancel' })
connect()
